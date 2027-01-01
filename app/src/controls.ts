import { MercatorCoordinate, type Map } from "maplibre-gl";
import { h } from "./dom";

// Turning, tilting, moving and zooming the map. In 3D a drag turns it and a drag with Shift held moves it, from above it is the
// other way round. Two fingers on a trackpad always move it.

const TURN_STEP = 45;
const TURN_PER_SECOND = 75; // degrees, while an arrow is held
const HOLD_MS = 250;
const DRAG_PIXELS = 3; // a smaller move is a click
const DRAG_DEGREES = { turn: 0.4, tilt: 0.3 }; // per pixel
const GLIDE_MS = 500; // how long the map goes on turning after a quick drag
const STILL_MS = 60; // a pause before letting go, after which it does not
const SWIPE_GAP_MS = 200; // a longer pause starts a new swipe
const WHEEL_NOTCH = 120; // what browsers report for one step of a mouse wheel
const MAC_NOTCH = 4.000244140625; // pixels that one slow step of a mouse wheel scrolls on a Mac
const TILE_PIXELS = 512; // width of the whole world at zoom 0
const TWIST_SLACK = 8; // degrees that fingers turn by accident while pinching
const LEVEL = 10; // a smaller tilt counts as looking from above
const SHALLOWEST = 20; // degrees of tilt that a drag in 3D leaves

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const touch = matchMedia("(pointer: coarse)");

/** Every browser still sends the old number of a scroll next to the new one. */
type Scroll = WheelEvent & { wheelDeltaX: number; wheelDeltaY: number };

/** What Safari on a Mac sends for a pinch or a twist on the trackpad. */
type Gesture = MouseEvent & { scale: number; rotation: number };

/** The visitor switched 3D off. */
export const choseFlat = () => localStorage.getItem("flat") === "yes";

/** Adds the buttons. Tells whether the visitor has turned or tilted the map, so that the page can leave their view alone. */
export function addControls(map: Map, into: HTMLElement, rise: () => void): () => boolean {
  /** Whether the visitor wants to look from above. The map may still be on its way there or back. */
  let flat = choseFlat();
  let turned = flat;
  const look = (fromAbove: boolean) => {
    flat = fromAbove;
    if (flat) localStorage.setItem("flat", "yes");
    else localStorage.removeItem("flat");
    say();
  };

  // The tip stays until the visitor has done the less obvious thing once.
  const [lesson, text] = touch.matches ? ["turned", "Turn and tilt with two fingers"] : ["moved", "Drag to turn, two fingers or Shift + drag to move"];
  const tip = h("p", { className: "tip" }, text);
  if (!localStorage.getItem(lesson)) map.getContainer().append(tip);
  const learned = () => {
    if (!tip.isConnected) return;
    tip.remove();
    localStorage.setItem(lesson, "yes");
  };
  map.on("dragend", () => !touch.matches && !flat && learned());
  const byHand = () => {
    turned = true;
    if (touch.matches) learned();
  };

  const ease = (to: { bearing?: number; pitch?: number }) => map.easeTo({ ...to, duration: calm.matches ? 0 : 400 });

  /** A click turns by a step, and holding keeps turning. */
  const arrow = (sign: string, name: string, direction: 1 | -1) => {
    let timer = 0;
    let held = false;
    let turning = false;
    const release = () => {
      clearTimeout(timer);
      turning = false;
    };
    return h(
      "button",
      {
        type: "button",
        ariaLabel: name,
        title: name,
        onpointerdown: () => {
          held = false;
          timer = window.setTimeout(() => {
            held = turning = true;
            byHand();
            let before = performance.now();
            const step = (now: number) => {
              if (!turning) return;
              map.setBearing(map.getBearing() + (direction * TURN_PER_SECOND * (now - before)) / 1000);
              before = now;
              requestAnimationFrame(step);
            };
            requestAnimationFrame(step);
          }, HOLD_MS);
        },
        onpointerup: release,
        onpointerleave: release,
        onpointercancel: release,
        oncontextmenu: (event) => event.preventDefault(),
        onclick: () => {
          if (!held) turnTo((goal ?? map.getBearing()) + direction * TURN_STEP);
          held = false;
        },
      },
      sign,
    );
  };
  /** Where the map is turning to, so that quick clicks add up. */
  let goal: number | undefined;
  const turnTo = (bearing: number) => {
    byHand();
    ease({ bearing });
    goal = bearing;
  };
  map.on("moveend", () => (goal = undefined));

  const compass = h("button", { type: "button", className: "compass", ariaLabel: "Turn north to the top", title: "Drag to turn, click for north" }, h("span", {}, "N"));
  let dragged = false;
  compass.onpointerdown = (down) => {
    compass.setPointerCapture(down.pointerId);
    dragged = false;
    const { left, top, width, height } = compass.getBoundingClientRect();
    const angle = (event: PointerEvent) => (Math.atan2(event.clientY - top - height / 2, event.clientX - left - width / 2) * 180) / Math.PI;
    const [from, bearing] = [angle(down), map.getBearing()];
    compass.onpointermove = (event) => {
      dragged ||= Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) >= DRAG_PIXELS;
      if (!dragged) return;
      byHand();
      map.setBearing(bearing - (angle(event) - from));
    };
  };
  compass.onpointerup = compass.onpointercancel = () => (compass.onpointermove = null);
  compass.onclick = () => dragged || turnTo(0);

  const tilt = h("button", { type: "button", className: "tilt" });
  tilt.onclick = () => {
    byHand();
    look(!flat);
    if (flat) ease({ pitch: 0 });
    else rise();
  };
  const say = () => {
    compass.style.setProperty("--turn", `${-map.getBearing()}deg`);
    tip.hidden = flat && !touch.matches;
    tilt.textContent = flat ? "3D" : "2D";
    tilt.ariaLabel = tilt.title = flat ? "Tilt the map to see the hills" : "Look from above";
  };
  map.on("move", say);
  say();

  into.append(
    arrow("↺", "Turn left", 1),
    compass,
    arrow("↻", "Turn right", -1),
    tilt,
    h("button", { type: "button", ariaLabel: "Zoom out", title: "Zoom out", onclick: () => map.zoomOut() }, "−"),
    h("button", { type: "button", ariaLabel: "Zoom in", title: "Zoom in", onclick: () => map.zoomIn() }, "+"),
  );

  /** Turns and tilts around the middle of the map. */
  const turnBy = (turn: number, tilt: number) => {
    const pitch = map.getPitch();
    map.jumpTo({ bearing: map.getBearing() + turn, pitch: Math.max(pitch + tilt, flat ? 0 : Math.min(pitch, SHALLOWEST)) });
    if (flat && map.getPitch() > LEVEL) look(false);
    byHand();
  };

  // In 3D a drag turns the map and with a key held it moves it, from above it is the other way round. MapLibre does the moving.
  // Its own turning ends by aiming at the nearest hill in the middle of the screen, which throws the map closer.
  const view = map.getCanvasContainer();
  map.dragRotate.disable();
  view.addEventListener("contextmenu", (event) => event.preventDefault());
  let turning = false;
  view.addEventListener("click", (event) => turning && event.stopImmediatePropagation(), true); // letting go after a turn is no click
  view.addEventListener(
    "mousedown",
    (down) => {
      turning = false;
      if (touch.matches) return;
      const withKey = down.shiftKey || down.altKey || down.metaKey;
      if (!(down.button === 2 || (down.button === 0 && (down.ctrlKey || withKey === flat)))) return;
      map.dragPan.disable();
      let last = down;
      let speed = { x: 0, y: 0 }; // pixels per millisecond
      const done = new AbortController();
      const end = () => {
        done.abort();
        map.dragPan.enable();
        if (!turning) return;
        if (!flat && map.getPitch() < SHALLOWEST) return rise();
        if (calm.matches || performance.now() - last.timeStamp > STILL_MS) return;
        const glide = GLIDE_MS / 3; // at this length the easing below starts as fast as the drag ended
        const pitch = Math.max(map.getPitch() - speed.y * glide * DRAG_DEGREES.tilt, flat ? 0 : SHALLOWEST);
        map.easeTo({ bearing: map.getBearing() + speed.x * glide * DRAG_DEGREES.turn, pitch, duration: GLIDE_MS, easing: (t) => 1 - (1 - t) ** 3 });
      };
      const move = (event: MouseEvent) => {
        if (!event.buttons) return end(); // let go outside the window
        const [x, y] = [event.clientX - last.clientX, event.clientY - last.clientY];
        if (!turning && Math.hypot(x, y) < DRAG_PIXELS) return;
        if (!turning) map.stop();
        turning = true;
        const time = Math.max(1, event.timeStamp - last.timeStamp);
        speed = { x: (speed.x + x / time) / 2, y: (speed.y + y / time) / 2 };
        last = event;
        turnBy(x * DRAG_DEGREES.turn, -y * DRAG_DEGREES.tilt);
      };
      addEventListener("mousemove", move, { signal: done.signal });
      addEventListener("mouseup", end, { signal: done.signal });
      addEventListener("blur", end, { signal: done.signal });
    },
    true,
  );

  /** Pulls the ground along with the fingers. Going by the flat map keeps a hill in front from catching the movement. */
  const moveBy = (x: number, y: number) => {
    const center = MercatorCoordinate.fromLngLat(map.getCenter());
    const world = TILE_PIXELS * 2 ** map.getZoom();
    const turn = (map.getBearing() * Math.PI) / 180;
    const far = y / Math.cos((map.getPitch() * Math.PI) / 180); // a tilted map shows more ground in each pixel up and down
    const [east, south] = [x * Math.cos(turn) - far * Math.sin(turn), x * Math.sin(turn) + far * Math.cos(turn)];
    map.jumpTo({ center: new MercatorCoordinate(center.x + east / world, center.y + south / world).toLngLat() });
  };

  /** A trackpad and a mouse wheel send the same event, and only the numbers in it tell them apart. */
  const fromTrackpad = ({ deltaMode, deltaX, deltaY, wheelDeltaX, wheelDeltaY }: Scroll) => {
    const [pixels, old] = Math.abs(deltaX) > Math.abs(deltaY) ? [deltaX, wheelDeltaX] : [deltaY, wheelDeltaY];
    if (deltaMode !== WheelEvent.DOM_DELTA_PIXEL || (pixels && pixels % MAC_NOTCH === 0)) return false;
    return !old || old % WHEEL_NOTCH !== 0 || old === -3 * pixels;
  };

  // A swipe with two fingers moves the map. MapLibre zooms on a pinch and on a mouse wheel.
  let swipe = { at: -Infinity, moves: false };
  let ended = 0;
  view.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey) return; // a pinch
      const begins = event.timeStamp - swipe.at > SWIPE_GAP_MS;
      swipe = { at: event.timeStamp, moves: begins ? fromTrackpad(event as Scroll) : swipe.moves };
      if (!swipe.moves) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      moveBy(event.deltaX, event.deltaY);
      if (flat) return;
      learned();
      clearTimeout(ended);
      ended = window.setTimeout(() => !flat && map.getPitch() < SHALLOWEST && rise(), SWIPE_GAP_MS); // it was still on its way up
    },
    { capture: true, passive: false },
  );

  // Safari on a Mac tells about a pinch and a twist on the trackpad, and would zoom the whole page. On a phone MapLibre reads the fingers itself.
  if (!navigator.maxTouchPoints) {
    let from = { bearing: 0, zoom: 0 };
    view.addEventListener("gesturestart", (event) => {
      event.preventDefault();
      from = { bearing: map.getBearing(), zoom: map.getZoom() };
    });
    view.addEventListener("gesturechange", (event) => {
      event.preventDefault();
      const { scale, rotation, clientX, clientY } = event as Gesture;
      const twist = Math.sign(rotation) * Math.max(0, Math.abs(rotation) - TWIST_SLACK);
      const { left, top } = view.getBoundingClientRect();
      map.easeTo({ duration: 0, around: map.unproject([clientX - left, clientY - top]), zoom: from.zoom + Math.log2(scale), bearing: from.bearing - twist });
      if (twist) byHand();
    });
  }

  // Two fingers on a screen, and the keyboard.
  for (const event of ["rotateend", "pitchend"] as const) map.on(event, ({ originalEvent }) => originalEvent && byHand());
  map.on("pitchend", ({ originalEvent }) => originalEvent && look(map.getPitch() <= LEVEL));
  return () => turned;
}
