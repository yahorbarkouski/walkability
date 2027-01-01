import { addProtocol, Map, Marker, setWorkerUrl, type GeoJSONSource, type MapGeoJSONFeature, type PointLike } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { Protocol } from "pmtiles";
import { about, cities, city, classIn, colorOf, file, labelOf, type Home, type Position } from "./about";
import { $, h, link, swatch } from "./dom";
import { hideHill, showWalk } from "./hill";
import { loadStreets, positionIn, type Match } from "./search";
import "./style.css";
import { HOUSE_ZOOM, mapStyle, opacities, type Look, type Own, type Shapes } from "./style";
import { harderWay, nodeNear, stretches, wayHome, type Spot } from "./walk";

type Properties = Record<string, string | number | boolean | undefined>;
type Saved = { title: string; at: Position; level: number };

const HIT_PIXELS = 6;
const NEAR_PIXELS = 40;
const NEAR_HOUSE_METRES = 60;
const SAME_HOUSE_METRES = 15; // an address often sits at the gate or on the wall
const FLOOR_METRES = 3;
const NOTICED_METRES = 5; // a smaller climb on a trip is called flat
const CLOSE_ZOOM = 16;
const AREA_ZOOM = 14.6;
const START_PADDING = 24;

const streets = loadStreets(file("search.json"));
const night = matchMedia("(prefers-color-scheme: dark)");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const empty: Shapes = { type: "FeatureCollection", features: [] };
const line = (points: Position[]) => ({ type: "LineString" as const, coordinates: points });
const point = (at: Position, properties = {}) => ({ type: "Feature" as const, geometry: { type: "Point" as const, coordinates: at }, properties });
const address = () => new URLSearchParams(location.search);

// Map

const look: Look = { night: night.matches, picked: new Set(), quiet: false };
const own: Own = { chosen: empty, route: empty, places: empty, saved: empty };
const linked = address().get("at");
/** The page was opened from a link to a place, which says nothing about how to look at the map. */
let arriving = Boolean(linked) && !location.hash;

setWorkerUrl(workerUrl);
addProtocol("pmtiles", new Protocol().tile);
const map = new Map({
  container: "map",
  style: mapStyle(look, own),
  ...(linked ? { center: fromText(linked), zoom: CLOSE_ZOOM } : { bounds: about.start, fitBoundsOptions: { padding: START_PADDING } }),
  maxBounds: [about.bbox[0] - 0.15, about.bbox[1] - 0.1, about.bbox[2] + 0.15, about.bbox[3] + 0.1],
  minZoom: 10.5,
  hash: true,
  attributionControl: false,
  dragRotate: false,
  pitchWithRotate: false,
});
map.touchZoomRotate.disableRotation();
$("#zoom").append(
  h("button", { type: "button", ariaLabel: "Zoom out", onclick: () => map.zoomOut() }, "−"),
  h("button", { type: "button", ariaLabel: "Zoom in", onclick: () => map.zoomIn() }, "+"),
);
night.addEventListener("change", () => {
  look.night = night.matches;
  map.setStyle(mapStyle(look, own));
});
// Whatever was shown or picked while a style was loading.
map.on("style.load", () => {
  for (const id of Object.keys(own) as (keyof Own)[]) show(id, own[id]);
  restyle();
});

function show(id: keyof Own, data: Shapes) {
  own[id] = data;
  map.getSource<GeoJSONSource>(id)?.setData(data as Parameters<GeoJSONSource["setData"]>[0]);
}

function restyle() {
  if (map.getLayer("streets")) for (const [layer, property, value] of opacities(look)) map.setPaintProperty(layer, property as "line-opacity", value);
}

function quiet(on: boolean) {
  if (look.quiet === on) return;
  look.quiet = on;
  restyle();
}

/** Moves close enough to see streets around a point, unless they are on the screen already. Tells whether it moved. */
async function bringIntoView(at: Position) {
  const { x, y } = map.project(at);
  const { clientWidth, clientHeight } = map.getContainer();
  const seen = map.getZoom() >= HOUSE_ZOOM && x > 0 && y > 0 && x < clientWidth && y < clientHeight;
  if (!seen) map.flyTo({ center: at, zoom: Math.max(map.getZoom(), CLOSE_ZOOM), duration: calm.matches ? 0 : 900 });
  if (!seen || !map.loaded()) await map.once("idle");
  return !seen;
}

const pixelsFor = (metres: number, at: Position) => (metres * 512 * 2 ** map.getZoom()) / (40_075_017 * Math.cos((at[1] * Math.PI) / 180));

type Found = { feature: MapGeoJSONFeature; at: Position };

function linesOf(shape: MapGeoJSONFeature["geometry"]): Position[][] {
  if (shape.type === "LineString") return [shape.coordinates as Position[]];
  if (shape.type === "MultiLineString" || shape.type === "Polygon") return shape.coordinates as Position[][];
  return shape.type === "MultiPolygon" ? (shape.coordinates.flat() as Position[][]) : [];
}

/** The house or street closest to a point of the map, and its own point closest to it. */
function nearest(to: Position, pixels: number, wanted = (_: Properties) => true, layers = ["streets", "homes"]): Found | undefined {
  if (!layers.every((layer) => map.getLayer(layer))) return;
  const { x, y } = map.project(to);
  const inside = map.queryRenderedFeatures([x, y], { layers }).find((f) => f.layer.id === "homes" && wanted(f.properties));
  const box: [PointLike, PointLike] = [[x - pixels, y - pixels], [x + pixels, y + pixels]];
  let found: MapGeoJSONFeature | undefined;
  let closest = pixels;
  let touched: [number, number] = [x, y];
  for (const feature of map.queryRenderedFeatures(box, { layers })) {
    if (!wanted(feature.properties)) continue;
    const lines = linesOf(feature.geometry);
    for (const points of lines.map((l) => l.map((c) => map.project(c)))) {
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1]!, points[i]!];
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const [px, py] = [a.x + t * dx, a.y + t * dy];
        const away = Math.hypot(px - x, py - y);
        if (away < closest) [closest, found, touched] = [away, feature, [px, py]];
      }
    }
  }
  if (inside && closest > 4) return { feature: inside, at: to };
  return found && { feature: found, at: map.unproject(touched).toArray() as Position };
}

const hasTrips = (p: Properties) => p["m"] !== undefined;

function choose(at: Position) {
  return nearest(at, HIT_PIXELS) ?? nearest(at, Math.max(NEAR_PIXELS, pixelsFor(NEAR_HOUSE_METRES, at)), hasTrips) ?? nearest(at, NEAR_PIXELS);
}

function chooseHouse(at: Position) {
  const reach = Math.max(NEAR_PIXELS, pixelsFor(NEAR_HOUSE_METRES, at));
  return nearest(at, pixelsFor(SAME_HOUSE_METRES, at), undefined, ["homes"]) ?? nearest(at, reach, hasTrips, ["streets"]) ?? nearest(at, reach, undefined, ["streets"]);
}

/** While the map is small, every house is a dot. */
function dotAt(to: Position) {
  const { x, y } = map.project(to);
  const away = (f: MapGeoJSONFeature) => map.project(middle(f)).dist(map.project(to));
  const middle = (f: MapGeoJSONFeature) => (f.geometry as { coordinates: Position }).coordinates;
  const box: [PointLike, PointLike] = [[x - HIT_PIXELS, y - HIT_PIXELS], [x + HIT_PIXELS, y + HIT_PIXELS]];
  const dots = map.getLayer("dots") && map.getZoom() < HOUSE_ZOOM ? map.queryRenderedFeatures(box, { layers: ["dots"] }) : [];
  const [dot] = dots.sort((a, b) => away(a) - away(b));
  return dot && { feature: dot, at: middle(dot) };
}

map.on("click", ({ lngLat }) => {
  hint.hidden = true;
  const at = lngLat.toArray() as Position;
  const found = dotAt(at) ?? choose(at);
  if (found) go(found.at);
  else if (map.getZoom() < HOUSE_ZOOM) visit(at);
});

const hint = $("#hint");
map.on("mousemove", ({ lngLat, originalEvent: { clientX, clientY } }) => {
  const at = lngLat.toArray() as Position;
  const found = dotAt(at) ?? nearest(at, HIT_PIXELS);
  map.getCanvas().style.cursor = found ? "pointer" : "";
  hint.hidden = !found;
  if (!found) return;
  const p = found.feature.properties as Properties;
  const kind = found.feature.layer.id;
  const level = kind === "streets" ? (p["steep"] as number) : levelOf(p);
  const reason = kind === "dots" ? "" : kind === "homes" ? judge(p).reason : p["stairs"] ? "stairs" : `${p["slope"]}% slope`;
  hint.replaceChildren(swatch(colorOf(level)), [labelOf(level), reason].filter(Boolean).join(", "));
  if (kind !== "streets") pointAt(found);
  hint.style.transform = `translate(${Math.min(clientX + 14, innerWidth - hint.offsetWidth - 8)}px, ${clientY + 16}px)`;
});
map.on("mouseout", () => (hint.hidden = true));
map.on("movestart", () => (hint.hidden = true));

// The hill: walks home to a few example houses on the front page, or the walk home to the chosen house

const POINTED_MS = 120; // a pointer that only passes over a house changes nothing
const walker = new Marker({ element: h("i", { className: "walker" }) });
let onStage = 0;
let pointed = "";
let pointing = 0;

function clearStage() {
  onStage++;
  clearTimeout(pointing);
  pointed = "";
  hideHill();
  walker.remove();
  $("#hill").hidden = true;
}

async function showHome({ at, level, walk }: Home, where?: string | Node) {
  const mine = ++onStage;
  const way = await wayHome(walk.node, walk.from, { at, up: walk.up });
  if (mine !== onStage || way.length < 2) return;
  const { spots, leaving } = harderWay(way);
  $("#hill").hidden = false;
  $("#walk").replaceChildren(swatch(colorOf(level)), h("b", {}, labelOf(level)), leaving ? " walk from home" : " walk home", ...(where ? [", ", where] : []));
  void showWalk(spots, { arrived: () => mine === onStage && showExamples() });
}

let example = 0;

/** The hardest first: it shows at once what this is about. */
function showExamples() {
  const home = about.examples.at(-1 - (example++ % about.examples.length));
  if (home) void showHome(home, link(home.street, () => go(home.at)));
}

/** On the front page the hill follows the pointer over the map. */
function pointAt({ feature, at }: Found) {
  const p = feature.properties as Properties;
  if (address().size || p["from"] === undefined || pointed === String(feature.id ?? at)) return;
  pointed = String(feature.id ?? at);
  clearTimeout(pointing);
  pointing = window.setTimeout(async () => {
    const from = p["from"] as number;
    const node = (p["node"] as number | undefined) ?? (await nodeNear(at, from));
    if (node !== undefined) void showHome({ at, level: levelOf(p), walk: { node, up: p["door_up"] as number, from } });
  }, POINTED_MS);
}

// What a house or street says

const metres = (value: number) => (value < 950 ? `${Math.round(value / 10) * 10} m` : `${(value / 1000).toFixed(1)} km`);

const levelOf = (p: Properties) => Math.floor((p["h"] as number) / 100);

function judge(p: Properties) {
  const value = (key: string) => p[key] as number;
  const minutes = Math.round(value("m") / 10);
  const reached = about.destinations.filter((d) => p[`${d.key}_metres`] !== undefined);
  const climbOf = (key: string) => value(`${key}_up_there`) + value(`${key}_up_back`);
  const hilliest = reached.filter((d) => d.everyday).sort((a, b) => climbOf(b.key) - climbOf(a.key))[0];
  const climb = hilliest ? climbOf(hilliest.key) : 0;
  const byClimb = classIn(climb, "climbUpto") > classIn(value("m") / 10, "upto");
  return { level: levelOf(p), minutes, climb, hilliest, byClimb, reached, reason: byClimb ? `${climb} m of climbing` : `an average trip is ${minutes} min` };
}

const verdict = (level: number, ...rest: (string | Node)[]) => h("p", { className: "verdict" }, swatch(colorOf(level)), h("b", {}, labelOf(level)), ...rest);

function living(p: Properties) {
  const { level, minutes, climb, hilliest, byClimb } = judge(p);
  return verdict(
    level,
    byClimb
      ? `. Going ${hilliest!.everyday} and back is like climbing ${Math.round(climb / FLOOR_METRES)} floors.`
      : `. An average trip there and back takes as much effort as ${minutes} minutes of flat walking.`,
  );
}

const start = () =>
  link(`Back to ${about.city}`, () => {
    go();
    map.fitBounds(about.start, { padding: START_PADDING, duration: calm.matches ? 0 : 900 });
  });

let turn = 0;

/** Explains the house or street at a point. An address from the search brings its own title. */
async function explain(at: Position, title?: string) {
  const mine = ++turn;
  onStage++;
  const [flew, { inEnglish }] = await Promise.all([bringIntoView(at), streets]);
  const moved = flew || arriving;
  arriving = false;
  if (mine !== turn) return;
  const found = title ? chooseHouse(at) : choose(at);
  $("main").className = "inside";
  $("#back").replaceChildren(start());
  if (!found) {
    unmark();
    clearStage();
    const text = `There is no street within ${NEAR_HOUSE_METRES} m on the map`;
    return turnTo(title ?? "Nothing here", h("p", {}, text));
  }
  const { feature } = found;
  const p = feature.properties as Properties;
  const isHouse = feature.layer.id === "homes";
  const name = p["name"] as string | undefined;
  // Pavements are drawn apart from their street and carry no name of their own.
  const beside = () => nearest(at, 3 * NEAR_PIXELS, (p) => p["name"] !== undefined, ["streets"])?.feature.properties["name"] as string | undefined;
  const near = (street = beside()) => (street ? `${isHouse ? "House near" : "Near"} ${street}` : isHouse ? "House" : "Unnamed street");
  const heading = title ?? (name ? (isHouse ? inEnglish(name, at) : name) : near());

  show("chosen", { type: "Feature", geometry: feature.geometry, properties: {} });
  quiet(true);
  const street = isHouse ? [] : aboutStreet(p);
  if (!hasTrips(p)) {
    show("places", empty);
    show("route", empty);
    clearStage();
    return turnTo(heading, ...street, h("p", {}, "On the map this street is cut off from the rest of the city, so there are no trips to show."));
  }
  const { level, byClimb, hilliest, reached } = judge(p);
  const door = isHouse ? { at, up: p["door_up"] as number } : undefined;
  const trips = tripList(p, door, mine);
  const place: Saved = { title: heading, at, level };
  turnTo(
    heading,
    ...(isHouse ? [living(p)] : [...street, h("h2", {}, "Living here"), living(p)]),
    trips.list,
    h("p", { className: "small" }, `Minutes are there and back, and a steep one counts as several flat ones.${reached.length < about.destinations.length ? ` A place that is too far counts as ${about.longestRoundTrip}.` : ""}`),
    actions(place),
  );
  document.title = `${heading}: ${labelOf(level)}`;
  show("places", {
    type: "FeatureCollection",
    features: reached.filter((d) => !p[`${d.key}_ride`]).map((d) => point([(p[`${d.key}_lon`] as number) / 1e6, (p[`${d.key}_lat`] as number) / 1e6], { label: d.key === "city" ? (p["city_name"] ?? "City") : d.label })),
  });
  await trips.open(byClimb ? hilliest!.key : reached[0]!.key, moved);
}

function aboutStreet(p: Properties) {
  const level = p["steep"] as number;
  const surface = (p["surface"] as string | undefined) ?? "surface not recorded";
  const pavement = p["pavement"] === undefined ? p["cars"] && "probably no pavement" : p["pavement"] ? "has a pavement" : "no pavement";
  const facts = [surface, pavement].filter(Boolean).join(", ");
  return [verdict(level, p["stairs"] ? ", stairs" : `, about ${p["slope"]}% slope`), h("p", { className: "small" }, facts.charAt(0).toUpperCase() + facts.slice(1))];
}

function tripList(p: Properties, door: { at: Position; up: number } | undefined, mine: number) {
  const value = (key: string) => p[key] as number;
  const rows: Record<string, HTMLButtonElement> = {};
  const list = h("ol", { className: "trips" });
  for (const { key, label } of about.destinations) {
    if (p[`${key}_metres`] === undefined) {
      list.append(h("li", { className: "soft" }, `${label}: too far`));
      continue;
    }
    const either = p[`${key}_either`] !== undefined;
    const name = p[`${key}_name`] as string | undefined;
    const place = either ? "On foot or by bus" : p[`${key}_ride`] ? `Bus or metro from ${name ?? "the stop"}` : name;
    const [there, back] = [value(`${key}_up_there`), value(`${key}_up_back`)];
    const ups = [there >= NOTICED_METRES && `${there} m there`, back >= NOTICED_METRES && `${back} m on the way back`].filter(Boolean);
    const climb = ups.length ? `up ${either ? "about " : ""}${ups.join(", ")}` : "flat";
    const facts = [place, !either && metres(value(`${key}_metres`)), climb].filter(Boolean);
    rows[key] = h(
      "button",
      { type: "button", onclick: () => open(key, true) },
      h("span", { className: "name" }, label),
      h("span", { className: "minutes" }, `${Math.round((value(`${key}_there`) + value(`${key}_back`)) / 10)} min`),
      h("span", { className: "small" }, facts.join(" · ")),
    );
    list.append(h("li", {}, rows[key]));
  }

  const open = async (key: string, whole = false) => {
    for (const [other, row] of Object.entries(rows)) row.ariaPressed = String(other === key);
    const either = p[`${key}_either`] !== undefined;
    const from = !either && p[`${key}_ride`] ? "transit" : key;
    const spots = await wayHome(value("node"), about.destinations.findIndex((d) => d.key === from), door);
    if (mine !== turn || rows[key]!.ariaPressed !== "true" || spots.length < 2) return;
    const label = about.destinations.find((d) => d.key === key)!.label.toLowerCase();
    const name = either ? "the city" : ((p[`${key}_name`] as string | undefined) ?? `the ${label}`);
    const { spots: harder, leaving } = harderWay(spots);
    onStage++;
    $("#hill").hidden = false;
    $("#walk").replaceChildren(leaving ? `The walk from ${door ? "home" : "here"} to ${name}` : `The walk ${door ? "home" : "back"} from ${name}`);
    void showWalk(harder, { moved: (at) => walker.setLngLat(at).addTo(map) });
    show("route", {
      type: "FeatureCollection",
      features: stretches(spots).map((s) => ({ type: "Feature", geometry: line(s.spots.map((spot) => spot.at)), properties: { steep: s.level } })),
    });
    if (whole) fit(spots);
  };
  return { list, open };
}

function fit(spots: Spot[]) {
  const [lons, lats] = [spots.map((s) => s.at[0]), spots.map((s) => s.at[1])];
  map.fitBounds([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)], { padding: 72, maxZoom: 17, duration: calm.matches ? 0 : 700 });
}

const visit = (at: Position) => map.flyTo({ center: at, zoom: AREA_ZOOM, duration: calm.matches ? 0 : 900 });

function unmark() {
  for (const id of ["chosen", "route", "places"] as const) show(id, empty);
  quiet(false);
}

// Places to compare, kept in this browser

const saved: Saved[] = JSON.parse(localStorage.getItem("places") ?? "[]");
const same = (a: Position, b: Position) => a[0] === b[0] && a[1] === b[1];

const savedHere = () => saved.filter((s) => isHere(s.at));

function keep(places: Saved[]) {
  saved.splice(0, Infinity, ...places);
  localStorage.setItem("places", JSON.stringify(saved));
  lists();
}

function markSaved() {
  show("saved", { type: "FeatureCollection", features: savedHere().map(({ at }, i) => point(at, { number: String(i + 1) })) });
}

function actions(place: Saved) {
  const toggle = link("", () => {
    keep(saved.some((s) => same(s.at, place.at)) ? saved.filter((s) => !same(s.at, place.at)) : [...saved, place]);
    say();
  });
  const say = () => (toggle.textContent = saved.some((s) => same(s.at, place.at)) ? "Remove from my list" : "Add to my list");
  say();
  const copy = link("Copy link", async () => {
    await navigator.clipboard.writeText(location.href);
    copy.textContent = "Copied";
    setTimeout(() => (copy.textContent = "Copy link"), 1500);
  });
  const [lon, lat] = place.at;
  const view = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`;
  return h("p", { className: "actions" }, toggle, h("a", { href: view, target: "_blank", rel: "noreferrer" }, "See the street"), copy);
}

// Pages

function turnTo(title: string, ...parts: Node[]) {
  document.title = title;
  $("#page").replaceChildren(h("h1", {}, title), ...parts);
  $("main").scrollTop = 0;
}

const row = (i: number, name: string, onclick: () => void, right: Node) => h("li", {}, h("span", { className: "number" }, String(i + 1)), link(name, onclick), right);

function shares(all: number[]) {
  const said = all.map((share, level) => `${labelOf(level)} ${Math.round(share * 100)}%`).join(", ");
  return h("span", { className: "right shares", role: "img", ariaLabel: said, title: said }, ...all.map((share, level) => h("i", { style: { "--share": String(share), "--color": colorOf(level) } })));
}

function lists() {
  const inside = $("main").className === "inside";
  const right = (level: number) => h("span", { className: "right soft" }, swatch(colorOf(level)), labelOf(level));
  const parts: Node[] = [];
  if (!inside) parts.push(h("p", { className: "soft" }, "Or pick a house on the map, or use ", link("your location", whereYouAre)));
  if (savedHere().length) parts.push(h("h2", {}, "My list"), h("ol", { className: "rows" }, ...savedHere().map((s, i) => row(i, s.title, () => go(s.at, s.title), right(s.level)))));
  if (!inside && about.areas.length) {
    parts.push(h("h2", {}, "Neighbourhoods, the easiest first"), h("ol", { className: "rows" }, ...about.areas.map((a, i) => {
      const item = row(i, a.name, () => visit(a.at), shares(a.shares));
      item.onpointerenter = () => void showHome(a.home, a.name);
      return item;
    })));
  }
  $("#lists").replaceChildren(...parts);
  markSaved();
}

function whereYouAre() {
  const say = (text: string) => $("#lists > p").replaceChildren(text);
  navigator.geolocation.getCurrentPosition(
    ({ coords }) => {
      const at: Position = [coords.longitude, coords.latitude];
      if (isHere(at)) go(at);
      else say(`You are outside ${about.city}`);
    },
    () => say("Your browser did not say where you are"),
  );
}

function front() {
  turn++;
  $("main").className = "";
  $("#back").replaceChildren(...(cities.length > 1 ? cities.map((c) => (c === city ? h("span", {}, c.name) : h("a", { href: `/${c.id}` }, c.name))) : []));
  unmark();
  clearStage();
  $("#hill").hidden = false;
  showExamples();
  turnTo(
    `Walking in ${about.city}`,
    h("p", {}, "See how hard the walk home is before you book or rent a place."),
    h("p", {}, "Hills, stairs, rough roads and missing pavements all count. Here is ", link("how it is measured", () => go("how")), "."),
  );
}

const numbered = (...items: string[]) => h("ol", { className: "rows" }, ...items.map((text, i) => h("li", {}, h("span", { className: "number" }, String(i + 1)), h("p", {}, text))));

function how() {
  turn++;
  $("main").className = "inside";
  $("#back").replaceChildren(start());
  unmark();
  clearStage();
  const range = (from: number | null | undefined, to: number | null) => (to === null ? `over ${from}` : from ? `${from} to ${to}` : `under ${to}`);
  turnTo(
    "How it is measured",
    h("p", {}, "Every house gets two marks, and the worse one counts, because one steep way home is enough to make a place hard to live in."),
    numbered(
      "Effort is the average trip there and back, in minutes of flat walking. Half of it is the way into the city, and the other half is the nearest food shop, pharmacy, café and stop. Climbs, stairs, rough surfaces and roads without a pavement add minutes.",
      "Climb is how many metres you go up on the hilliest everyday trip, there and back.",
    ),
    h("p", {}, "Streets have the colour of their own slope, and stairs always count as very hard."),
    h(
      "table",
      {},
      h("thead", {}, h("tr", {}, h("th"), h("th", {}, "Effort, min"), h("th", {}, "Climb, m"), h("th", {}, "Slope, %"))),
      h(
        "tbody",
        {},
        ...about.classes.map((c, i) => {
          const before = about.classes[i - 1];
          return h("tr", {}, h("th", {}, swatch(colorOf(i)), c.label), h("td", {}, range(before?.upto, c.upto)), h("td", {}, range(before?.climbUpto, c.climbUpto)), h("td", {}, range(before?.slopeUpto, c.slopeUpto)));
        }),
      ),
    ),
    h("h2", {}, "What it can get wrong"),
    numbered(
      "The heights come from a 30 m grid. The climb of a whole trip is more reliable than the slope of one short street.",
      "Many streets have no pavement or surface recorded. A small road without a recorded pavement counts as a little harder.",
      "Nobody has measured the slope inside tunnels.",
      "The limits between the colours are estimates, checked against only two real walks so far, both in Vake, Tbilisi.",
    ),
    h(
      "p",
      { className: "small" },
      "Streets and places come from ",
      h("a", { href: "https://www.openstreetmap.org/copyright" }, "OpenStreetMap"),
      ", heights from ",
      h("a", { href: "https://registry.opendata.aws/terrain-tiles/" }, "Terrain Tiles"),
      ".",
    ),
  );
}

// Addresses: `/` is the front page, `?at=41.7174,44.7656` a house or street, `?how` the explanation

function fromText(text: string): Position {
  const [lat, lon] = text.split(",").map(Number);
  return [lon!, lat!];
}

const isHere = ([lon, lat]: Position) => lon > about.bbox[0] && lon < about.bbox[2] && lat > about.bbox[1] && lat < about.bbox[3];

function go(to?: Position | string, title?: string) {
  const query = typeof to === "string" ? `?${to}` : to ? `?at=${to[1].toFixed(6)},${to[0].toFixed(6)}` : location.pathname;
  if (query !== (location.search || location.pathname)) history.pushState({ title }, "", query + location.hash);
  render();
}

function render() {
  const query = address();
  const at = query.get("at");
  const place = at ? explain(fromText(at), (history.state as { title?: string } | null)?.title) : query.has("how") ? how() : front();
  const plain = query.has("how");
  $("#search").hidden = plain;
  $<HTMLInputElement>("#search input").placeholder = at ? "Another address or Google Maps link" : "Address or Google Maps link";
  $<HTMLInputElement>("#search input").ariaLabel = "Address or Google Maps link";
  if (plain) $("#lists").replaceChildren();
  else if (at) $("main").className = "inside";
  if (!plain) lists();
  return place;
}

function enableSearch() {
  const input = $<HTMLInputElement>("#search input");
  const list = $("#matches");
  let matches: Match[] = [];
  let active = 0;

  const search = async (text: string): Promise<Match[]> => {
    const at = positionIn(text);
    if (at) return isHere(at) ? [{ label: "The place in this link", at, exact: false }] : [];
    return (await streets).find(text);
  };
  const nothing = (text: string) =>
    /goo\.gl/.test(text)
      ? "A short link hides the place. Open it, then copy the address of the page"
      : positionIn(text)
        ? `This place is outside ${about.city}`
        : `No such street in ${about.city}`;
  const showMatches = () => {
    const open = input.value.trim().length > 1 && document.activeElement === input;
    list.hidden = !open;
    input.ariaExpanded = String(open);
    list.replaceChildren(
      ...matches.map((match, i) =>
        h("li", {
          role: "option",
          id: `match-${i}`,
          textContent: match.label,
          ariaSelected: String(i === active),
          onpointerdown: (event) => (event.preventDefault(), pick(i)),
          onpointermove: () => i !== active && ((active = i), showMatches()),
        }),
      ),
    );
    if (open && matches.length === 0) list.append(h("li", { className: "none" }, nothing(input.value)));
    if (open && matches.length) input.setAttribute("aria-activedescendant", `match-${active}`);
    else input.removeAttribute("aria-activedescendant");
  };
  const pick = (i: number) => {
    const match = matches[i];
    if (!match) return;
    input.value = "";
    matches = [];
    input.blur();
    go(match.at, match.exact ? match.label : undefined);
  };

  input.oninput = async () => {
    const text = input.value;
    const found = await search(text);
    if (text === input.value) [matches, active] = [found, 0];
    showMatches();
  };
  input.onfocus = input.onblur = showMatches;
  input.onkeydown = (event) => {
    if (event.key === "Escape") input.blur();
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || matches.length === 0) return;
    event.preventDefault();
    active = (active + step + matches.length) % matches.length;
    showMatches();
  };
  $<HTMLFormElement>("#search").onsubmit = (event) => (event.preventDefault(), pick(active));
}

const legend = $("#legend");
legend.append(
  ...about.classes.map((c, level) => {
    const button = h("button", { type: "button", ariaPressed: "false" }, swatch(colorOf(level)), c.label);
    button.onclick = () => {
      if (!look.picked.delete(level)) look.picked.add(level);
      button.ariaPressed = String(look.picked.has(level));
      legend.classList.toggle("some", look.picked.size > 0);
      restyle();
    };
    return h("li", {}, button);
  }),
);
addEventListener("popstate", render);
addEventListener("keydown", (event) => event.key === "Escape" && location.search && document.activeElement?.tagName !== "INPUT" && go());

enableSearch();
render();
