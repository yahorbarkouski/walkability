import { addProtocol, Map, Marker, Point, setWorkerUrl, type FilterSpecification, type GeoJSONFeature, type GeoJSONSource, type MapGeoJSONFeature, type PointLike } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { Protocol } from "pmtiles";
import { about, cities, city, classIn, colorOf, file, labelOf, type Position } from "./about";
import { addControls, choseFlat } from "./controls";
import { $, h, link, swatch } from "./dom";
import { heightPicture, loadGround } from "./ground";
import { loadStreets, positionIn, type Match } from "./search";
import "./style.css";
import { HOUSE_ZOOM, mapStyle, onlyPicked, opacities, type Look, type Own, type Shapes } from "./style";
import { harderWay, paces, stretches, wayHome, type Spot } from "./walk";

type Properties = Record<string, string | number | boolean | undefined>;
type Saved = { title: string; at: Position; level: number };

const HIT_PIXELS = 6;
const LINE_PIXELS = 4; // this close to a street, the street is meant and not the house behind it
const ON_LINE_METRES = 0.5;
const AT_METRES = 5;
const NAMED_METRES = 100;
const NEAR_HOUSE_METRES = 60;
const SAME_HOUSE_METRES = 15; // an address often sits at the gate or on the wall
const FLOOR_METRES = 3;
const NOTICED_METRES = 5; // a smaller climb on a trip is called flat
const CLOSE_ZOOM = 16;
const OWN_SOURCES = ["walk", "relief"];
const PACE_METRES = 20; // between the dots that show a walk
const PICK_ZOOM = 15; // close enough to see single houses and streets
const AREA_ZOOM = 15.2;
const CITY_ZOOM = { wide: 12.8, phone: 11.8 };
const PHONE_PIXELS = 700;
const TILT = 62;
const HILL_METRES = { place: 1200, city: 4000 }; // how far around to look for the hill

const streets = loadStreets(file("search.json"));
const night = matchMedia("(prefers-color-scheme: dark)");
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const empty: Shapes = { type: "FeatureCollection", features: [] };
const line = (points: Position[]) => ({ type: "LineString" as const, coordinates: points });
const point = (at: Position, properties = {}) => ({ type: "Feature" as const, geometry: { type: "Point" as const, coordinates: at }, properties });
const address = () => new URLSearchParams(location.search);

// Map

const look: Look = { night: night.matches, picked: new Set() };
const own: Own = { chosen: empty, route: empty, places: empty, saved: empty };
const linked = address().get("at");
/** The page was opened from a link to a place, which says nothing about how to look at the map. */
let arriving = Boolean(linked) && !location.hash;

const [west, south, east, north] = about.start;
const CITY_VIEW = { center: [(west + east) / 2, (south + north) / 2] as Position, zoom: innerWidth < PHONE_PIXELS ? CITY_ZOOM.phone : CITY_ZOOM.wide };
/** Nothing in the address says where to look. */
const fresh = !linked && !location.hash;
setWorkerUrl(workerUrl);
addProtocol("pmtiles", new Protocol().tile);
const ground = loadGround();
addProtocol("relief", async ({ url }) => {
  const tile = url.slice("relief://".length).split("/").map(Number) as [number, number, number];
  return { data: await heightPicture(await ground, tile) };
});
const map = new Map({
  container: "map",
  style: mapStyle(look, own),
  ...(linked ? { center: fromText(linked), zoom: CLOSE_ZOOM, pitch: choseFlat() ? 0 : TILT } : choseFlat() ? CITY_VIEW : { bounds: about.start }),
  maxBounds: [about.bbox[0] - 0.15, about.bbox[1] - 0.1, about.bbox[2] + 0.15, about.bbox[3] + 0.1],
  minZoom: 10.5,
  hash: true,
  attributionControl: false,
  maxPitch: 66, // from lower down, a hill in front throws the map to another place when it is turned
  boxZoom: false, // Shift has another use, see controls.ts
  zoomLevelsToOverscale: undefined, // otherwise it downloads the same piece of the map again for every small square when zoomed in
});
const turnedByHand = addControls(map, $("#controls"), () => void rise());
/** Tilted and facing one way, until the visitor turns or tilts the map. From then on it keeps their view. */
const facing = (bearing: number) => (turnedByHand() ? {} : { pitch: TILT, bearing });
if (!choseFlat() && map.getPitch() === 0) {
  let moved = false;
  map.once("movestart", () => (moved = true));
  void ready().then(() => map.getPitch() === 0 && void (fresh && !moved ? seeCity("easeTo", 3200) : rise()));
}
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
  if (!map.getLayer("streets")) return;
  for (const [layer, property, value] of opacities(look)) map.setPaintProperty(layer, property as "line-opacity", value);
  map.setFilter("blocks", onlyPicked(look));
}

/** Waits until the map rests and our own part of it is here. The background comes from another site, and may be slow or missing. */
async function ready() {
  if (map.isMoving()) await map.once("moveend");
  do {
    map.triggerRepaint();
    await map.once("render");
  } while (!OWN_SOURCES.every((id) => map.getSource(id) && map.isSourceLoaded(id)));
}

const isOnScreen = (at: Position) => {
  const { x, y } = map.project(at);
  const { clientWidth, clientHeight } = map.getContainer();
  return x > 0 && y > 0 && x < clientWidth && y < clientHeight;
};

/** Leaves the map alone when a place is on the screen, close enough to tell about single houses. Otherwise goes there. */
async function bringIntoView(at: Position) {
  const onScreen = isOnScreen(at);
  if (onScreen && map.getZoom() >= HOUSE_ZOOM) {
    await ready();
    // Far from the viewer, a tilted map is too coarse.
    if (nearest(at, NEAR_HOUSE_METRES, hasTrips)) return;
  }
  map[onScreen ? "easeTo" : "flyTo"]({ center: at, zoom: Math.max(map.getZoom(), PICK_ZOOM), duration: calm.matches ? 0 : 900 });
  await ready();
}

type Kind = "streets" | "homes";
type Shape = GeoJSONFeature["geometry"];
type Found = { feature: GeoJSONFeature; kind: Kind | "dots"; at: Position };

function linesOf(shape: Shape): Position[][] {
  if (shape.type === "LineString") return [shape.coordinates as Position[]];
  if (shape.type === "MultiLineString" || shape.type === "Polygon") return shape.coordinates as Position[][];
  return shape.type === "MultiPolygon" ? (shape.coordinates.flat() as Position[][]) : [];
}

/** The point of a shape's lines closest to a place, measured on a plane such as the screen or the ground around that place. */
function closestOn(shape: Shape, to: Point, plane: (at: Position) => Point): { at: Position; away: number } {
  let best = { at: [0, 0] as Position, away: Infinity };
  for (const line of linesOf(shape)) {
    const points = line.map(plane);
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1]!, points[i]!];
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const t = Math.max(0, Math.min(1, ((to.x - a.x) * dx + (to.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const away = Math.hypot(a.x + t * dx - to.x, a.y + t * dy - to.y);
      const [from, next] = [line[i - 1]!, line[i]!];
      if (away < best.away) best = { at: [from[0] + t * (next[0] - from[0]), from[1] + t * (next[1] - from[1])], away };
    }
  }
  return best;
}

/** Where the walls of a house cross the line of latitude through a place, from west to east. */
const wallsAt = (shape: Shape, lat: number) =>
  linesOf(shape)
    .flatMap((line) => line.slice(1).flatMap((b, i) => (line[i]![1] > lat !== b[1] > lat ? [line[i]![0] + ((lat - line[i]![1]) * (b[0] - line[i]![0])) / (b[1] - line[i]![1])] : [])))
    .sort((a, b) => a - b);

const isInside = (shape: Shape, [lon, lat]: Position) => wallsAt(shape, lat).filter((wall) => wall < lon).length % 2 === 1;

/** A point inside a house: halfway between its south and north ends, in the middle of the widest part there. */
function insideOf(shape: Shape): Position {
  const lats = linesOf(shape).flat().map((c) => c[1]);
  const lat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const walls = wallsAt(shape, lat);
  let [west, east] = [walls[0]!, walls[1]!];
  for (let i = 2; i < walls.length; i += 2) if (walls[i + 1]! - walls[i]! > east - west) [west, east] = [walls[i]!, walls[i + 1]!];
  return [(west + east) / 2, lat];
}

/** The house or street drawn under a point of the screen. */
function drawnAt(to: Position): Found | undefined {
  const layers = ["streets", "blocks"];
  if (!layers.every((layer) => map.getLayer(layer))) return;
  const spot = map.project(to);
  const box: [PointLike, PointLike] = [[spot.x - HIT_PIXELS, spot.y - HIT_PIXELS], [spot.x + HIT_PIXELS, spot.y + HIT_PIXELS]];
  const house = map.queryRenderedFeatures(spot, { layers }).find((f) => f.layer.id !== "streets");
  const [line] = map
    .queryRenderedFeatures(box, { layers })
    .map((feature) => ({ feature, kind: (feature.layer.id === "streets" ? "streets" : "homes") as Kind, ...closestOn(feature.geometry, spot, (c) => map.project(c)) }))
    .sort((a, b) => a.away - b.away);
  if (house && !(line && line.away <= LINE_PIXELS)) return { feature: house, kind: "homes", at: insideOf(house.geometry) };
  if (!line || line.away > HIT_PIXELS) return;
  return line.kind === "homes" ? { ...line, at: insideOf(line.feature.geometry) } : line;
}

/** The house or street closest to a point on the ground. Hills and houses in front of it make no difference. */
function nearest(to: Position, metres: number, wanted = (_: Properties) => true, kinds: Kind[] = ["streets", "homes"]): Found | undefined {
  if (!map.getSource("walk")) return;
  const north = 111_320;
  const east = north * Math.cos((to[1] * Math.PI) / 180);
  const ground = ([lon, lat]: Position) => new Point((lon - to[0]) * east, (lat - to[1]) * north);
  const filter: FilterSpecification = ["<=", ["distance", { type: "Point", coordinates: to }], metres];
  const near = kinds.flatMap((kind) =>
    map.querySourceFeatures("walk", { sourceLayer: kind, filter }).flatMap((feature) => (wanted(feature.properties) ? [{ feature, kind, ...closestOn(feature.geometry, new Point(0, 0), ground) }] : [])),
  );
  const [first] = near.sort((a, b) => a.away - b.away);
  const house = near.find((n) => n.kind === "homes" && isInside(n.feature.geometry, to));
  if (house && !(first && first.away < ON_LINE_METRES)) return { ...house, at: to };
  return first && first.away <= metres ? first : undefined;
}

const hasTrips = (p: Properties) => p["m"] !== undefined;

function choose(at: Position) {
  return nearest(at, AT_METRES) ?? nearest(at, NEAR_HOUSE_METRES, hasTrips) ?? nearest(at, NEAR_HOUSE_METRES);
}

function chooseHouse(at: Position) {
  return nearest(at, SAME_HOUSE_METRES, undefined, ["homes"]) ?? nearest(at, NEAR_HOUSE_METRES, hasTrips, ["streets"]) ?? nearest(at, NEAR_HOUSE_METRES, undefined, ["streets"]);
}

/** While the map is small, or far from the viewer, every house is a dot. */
function dotAt(to: Position): Found | undefined {
  const { x, y } = map.project(to);
  const away = (f: MapGeoJSONFeature) => map.project(middle(f)).dist(map.project(to));
  const middle = (f: MapGeoJSONFeature) => (f.geometry as { coordinates: Position }).coordinates;
  const box: [PointLike, PointLike] = [[x - HIT_PIXELS, y - HIT_PIXELS], [x + HIT_PIXELS, y + HIT_PIXELS]];
  const dots = map.getLayer("dots") ? map.queryRenderedFeatures(box, { layers: ["dots"] }) : [];
  const [dot] = dots.sort((a, b) => away(a) - away(b));
  return dot && { feature: dot, kind: "dots", at: middle(dot) };
}

map.on("click", ({ lngLat }) => {
  hint.hidden = true;
  const at = lngLat.toArray() as Position;
  const found = dotAt(at) ?? drawnAt(at) ?? choose(at);
  if (found) go(found.at);
  else if (map.getZoom() < HOUSE_ZOOM) visit(at);
});

const hint = $("#hint");
map.on("mousemove", ({ lngLat, originalEvent: { clientX, clientY, buttons } }) => {
  if (buttons) return; // the map is being dragged
  const at = lngLat.toArray() as Position;
  const found = dotAt(at) ?? drawnAt(at);
  map.getCanvas().style.cursor = found ? "pointer" : "";
  hint.hidden = !found;
  if (!found) return;
  const p = found.feature.properties as Properties;
  const { kind } = found;
  const level = kind === "streets" ? (p["steep"] as number) : levelOf(p);
  const reason = kind === "dots" ? "" : kind !== "streets" ? judge(p).reason : p["stairs"] ? "stairs" : `${p["slope"]}% slope`;
  hint.replaceChildren(swatch(colorOf(level)), [labelOf(level), reason].filter(Boolean).join(", "));
  hint.style.transform = `translate(${Math.min(clientX + 14, innerWidth - hint.offsetWidth - 8)}px, ${clientY + 16}px)`;
});
map.on("mouseout", () => (hint.hidden = true));
map.on("movestart", () => (hint.hidden = true));

// Somebody walks the chosen way home on the map

const CLIMB_COSTS = 6; // metres of level walking in one metre up
const TOLD_METRES = 3;
const MS_PER_METRE = 8;
const [SHORTEST_MS, LONGEST_MS, REST_MS] = [7000, 26_000, 2000];
const label = h("span", {});
const walker = new Marker({ element: h("i", { className: "walker" }, label), opacityWhenCovered: "0.6" });
let walking = 0;

function clearStage() {
  walking++;
  walker.remove();
}

/** Sends somebody along a walk, again and again, telling how far up they are. Climbing takes them longer. */
function play(spots: Spot[]) {
  const mine = ++walking;
  const climbed = [0];
  const effort = [0];
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1]!, spots[i]!];
    const rise = Math.max(0, b.height - a.height);
    climbed.push(climbed[i - 1]! + rise);
    effort.push(effort[i - 1]! + b.metres - a.metres + CLIMB_COSTS * rise);
  }
  const whole = effort.at(-1)!;
  const place = (done: number) => {
    const next = Math.max(1, effort.findIndex((e) => e >= Math.min(done, whole)));
    const share = (done - effort[next - 1]!) / (effort[next]! - effort[next - 1]! || 1);
    const [a, b] = [spots[next - 1]!.at, spots[next]!.at];
    const mix = (x: number, y: number) => x + (y - x) * share;
    const up = mix(climbed[next - 1]!, climbed[next]!);
    walker.setLngLat([mix(a[0], b[0]), mix(a[1], b[1])]).addTo(map);
    label.textContent = up >= TOLD_METRES ? `${Math.round(up)} m up` : "";
  };
  if (calm.matches) return place(whole);
  const lasts = Math.min(LONGEST_MS, Math.max(SHORTEST_MS, whole * MS_PER_METRE));
  let began = performance.now();
  const step = (now: number) => {
    if (mine !== walking) return;
    const done = Math.max(0, Math.min(1, (now - began) / lasts)) * whole;
    place(done);
    if (done < whole) requestAnimationFrame(step);
    else setTimeout(() => ((began = performance.now()), requestAnimationFrame(step)), REST_MS);
  };
  requestAnimationFrame(step);
}

const bearingFrom = (a: Position, b: Position) => (Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI;

const boxOf = (spots: Spot[]): [number, number, number, number] => {
  const [lons, lats] = [spots.map((s) => s.at[0]), spots.map((s) => s.at[1])];
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
};

const ASIDE = 25; // degrees off the walk, or it would hide behind itself

/** Shows the whole walk from its lower end, so that the hill rises behind it. */
function lookUphill(spots: Spot[]) {
  const [a, b] = [spots[0]!, spots.at(-1)!];
  const [low, high] = a.height < b.height ? [a, b] : [b, a];
  map.fitBounds(boxOf(spots), { padding: 90, maxZoom: 16.6, ...facing(bearingFrom(low.at, high.at) - ASIDE), duration: calm.matches ? 0 : 1400 });
}

/** Makes room for a walk that runs off the screen, without turning the map. */
function makeRoom(spots: Spot[]) {
  if (spots.every(({ at }) => isOnScreen(at))) return;
  map.fitBounds(boxOf(spots), { padding: 90, maxZoom: map.getZoom(), bearing: map.getBearing(), duration: calm.matches ? 0 : 900 });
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
      : `. An average trip there and back takes as much effort as ${minutes} ${minutes === 1 ? "minute" : "minutes"} of flat walking.`,
  );
}

const start = () =>
  link(`Back to ${about.city}`, () => {
    go();
    void seeCity("flyTo", 1600);
  });

let turn = 0;

/** Explains the house or street at a point. An address from the search brings its own title. */
async function explain(at: Position, title?: string) {
  const mine = ++turn;
  const [{ inEnglish }] = await Promise.all([streets, bringIntoView(at)]);
  const frame = arriving ? lookUphill : undefined;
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
  const isHouse = found.kind !== "streets";
  const name = p["name"] as string | undefined;
  // Pavements are drawn apart from their street and carry no name of their own.
  const beside = () => nearest(at, NAMED_METRES, (p) => p["name"] !== undefined, ["streets"])?.feature.properties["name"] as string | undefined;
  const near = (street = beside()) => (street ? `${isHouse ? "House near" : "Near"} ${street}` : isHouse ? "House" : "Unnamed street");
  const heading = title ?? (name ? (isHouse ? inEnglish(name, at) : name) : near());

  show("chosen", { type: "Feature", geometry: feature.geometry, properties: isHouse ? { tall: p["tall"], h: p["h"] } : {} });
  const street = isHouse ? [] : aboutStreet(p);
  if (!hasTrips(p)) {
    show("places", empty);
    show("route", empty);
    clearStage();
    return turnTo(heading, ...street, h("p", {}, "On the map this street is cut off from the rest of the city, so there are no trips to show."));
  }
  const { level, byClimb, hilliest, reached } = judge(p);
  const door = isHouse ? { at: found.at, up: p["door_up"] as number } : undefined;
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
  await trips.open(byClimb ? hilliest!.key : reached[0]!.key, frame);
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
      { type: "button", onclick: () => open(key, makeRoom) },
      h("span", { className: "name" }, label),
      h("span", { className: "minutes" }, `${Math.round((value(`${key}_there`) + value(`${key}_back`)) / 10)} min`),
      h("span", { className: "small" }, facts.join(" · ")),
    );
    list.append(h("li", {}, rows[key]));
  }

  const open = async (key: string, frame?: (spots: Spot[]) => void) => {
    for (const [other, row] of Object.entries(rows)) row.ariaPressed = String(other === key);
    const either = p[`${key}_either`] !== undefined;
    const from = !either && p[`${key}_ride`] ? "transit" : key;
    const spots = await wayHome(value("node"), about.destinations.findIndex((d) => d.key === from), door);
    if (mine !== turn || rows[key]!.ariaPressed !== "true" || spots.length < 2) return;
    const harder = harderWay(spots);
    show("route", {
      type: "FeatureCollection",
      features: [
        ...stretches(spots).map((s) => ({ type: "Feature" as const, geometry: line(s.spots.map((spot) => spot.at)), properties: { steep: s.level } })),
        ...paces(spots, PACE_METRES).map(({ at, level }) => point(at, { steep: level })),
      ],
    });
    frame?.(harder);
    play(harder);
  };
  return { list, open };
}

/** The whole city, with its hills at the back. */
async function seeCity(move: "easeTo" | "flyTo", duration: number) {
  map[move]({ ...CITY_VIEW, ...facing(await uphill(CITY_VIEW.center, HILL_METRES.city)), duration: calm.matches ? 0 : duration });
}

/** Tilts the map. A map with north at the top also turns to its hill, because a hill in front would hide the streets. */
async function rise() {
  const bearing = map.getBearing() || (await uphill(map.getCenter().toArray() as Position, map.getZoom() < HOUSE_ZOOM ? HILL_METRES.city : HILL_METRES.place));
  map.easeTo({ pitch: TILT, bearing, duration: calm.matches ? 0 : 1200 });
}

/** The direction of the highest ground around a point. */
async function uphill([lon, lat]: Position, metres = HILL_METRES.place) {
  const heightAt = await ground;
  const reach = metres / 111_320;
  const around = [...Array(24).keys()].map((i) => {
    const angle = (i * Math.PI) / 12;
    return { degrees: i * 15, height: heightAt([lon + (reach * Math.sin(angle)) / Math.cos((lat * Math.PI) / 180), lat + reach * Math.cos(angle)]) };
  });
  return around.sort((a, b) => b.height - a.height)[0]!.degrees;
}

function visit(at: Position) {
  map.flyTo({ center: at, zoom: AREA_ZOOM, duration: calm.matches ? 0 : 1400 });
}

function unmark() {
  for (const id of ["chosen", "route", "places"] as const) show(id, empty);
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
    parts.push(h("h2", {}, "Neighbourhoods, the easiest first"), h("ol", { className: "rows" }, ...about.areas.map((a, i) => row(i, a.name, () => visit(a.at), shares(a.shares)))));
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
  $("#back").replaceChildren();
  unmark();
  clearStage();
  turnTo(
    `Walking in ${about.city}`,
    h("p", {}, "See how hard the walk home is before you book or rent a place."),
    h("p", {}, "Hills, stairs, rough roads and missing pavements all count. Here is ", link("how it is measured", () => go("how")), "."),
    cityList(),
  );
  $("h1").replaceChildren("Walking in ", h("button", { type: "button", className: "link city", popoverTargetElement: $("#cities") }, about.city));
}

/** Opens from the city's name in the heading. Arrows and first letters move through it. */
function cityList() {
  const all = cities.toSorted((a, b) => a.name.localeCompare(b.name));
  const links = all.map((c) => h("a", { href: `/${c.id}`, autofocus: c === city, ariaCurrent: c === city ? "page" : null }, c.name));
  const onkeydown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const now = links.findIndex((l) => l === document.activeElement);
    const others = [...links.slice(now + 1), ...links.slice(0, now)];
    const next = { ArrowDown: others[0], ArrowUp: others.at(-1) }[event.key] ?? others.find((l) => l.textContent.toLowerCase().startsWith(event.key.toLowerCase()));
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  return h("ul", { id: "cities", className: "rows", popover: "auto", ariaLabel: "Cities", onkeydown }, ...all.map((c, i) => h("li", {}, links[i], shares(c.shares))));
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
      "Effort is the average trip there and back, in minutes of flat walking. Half of it is the way into the city, and the other half is the nearest food shop, park or woods, café, stop and pharmacy. A food shop and a green place count three times as much as a pharmacy. Climbs, stairs, rough surfaces and roads without a pavement add minutes.",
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
      "The heights come from a satellite and are off by a few metres, and by 10 m in places. They are evened out along each street, but a flat street can still get a slope. The climb of a whole trip is more reliable.",
      "Many streets have no pavement or surface recorded. A small road without a recorded pavement counts as a little harder.",
      "Hills are drawn twice as tall as they are, so that they can be seen. Most houses have no number of floors on the map, so their height is a guess.",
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
