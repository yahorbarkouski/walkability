import type { ExpressionSpecification, FilterSpecification, GeoJSONSourceSpecification, LayerSpecification, RasterDEMSourceSpecification, StyleSpecification } from "maplibre-gl";
import { about, file } from "./about";

export const HOUSE_ZOOM = 14; // from here on, tiles carry every house and street with its explanation
const HILLS_TIMES = 2; // hills are drawn taller than they are, or a tilted map would show them almost flat

export type Look = {
  night: boolean;
  /** Classes to show, all of them when empty. */
  picked: Set<number>;
};
export type Shapes = GeoJSONSourceSpecification["data"];
export type Own = Record<"chosen" | "route" | "places" | "saved", Shapes>;

const TONES = {
  day: { page: "#fafafa", green: "#f2f3f1", water: "#e4e8ea", road: "#ebebeb", building: "#ececec", ink: "#0a0a0a", label: "#6b6b6b", shadow: "#6f6f6a", light: "#ffffff", cliff: "#b5b5b0" },
  night: { page: "#0a0a0a", green: "#0f1110", water: "#17191b", road: "#1d1d1d", building: "#1a1a1a", ink: "#f8f8f8", label: "#9a9a9a", shadow: "#000000", light: "#3a3a3a", cliff: "#000000" },
};

const expression = (value: unknown) => value as ExpressionSpecification;
const zoomed = (base: number, ...stops: (number | unknown)[]) => expression(["interpolate", ["exponential", base], ["zoom"], ...stops]);
const font = ["Noto Sans Regular"];
const latin = expression(["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]]);
const home = expression(["floor", ["/", ["get", "h"], 100]]);
const steep = expression(["get", "steep"]);

/** Houses in 3D can only be hidden one by one, not faded. */
export const onlyPicked = ({ picked }: Look) => (picked.size ? (["in", home, ["literal", [...picked]]] as FilterSpecification) : null);

/** How visible houses and streets are. It changes with the classes to show, everything else in the style does not. */
export function opacities({ picked }: Look): [layer: string, property: string, value: ExpressionSpecification][] {
  return [
    ["dots", "circle-opacity", expression(picked.size ? ["case", ["in", home, ["literal", [...picked]]], 0.9, 0] : 0.9)],
    ["streets", "line-opacity", zoomed(1, 14.2, 0, 15, picked.size ? 0 : 1)],
  ];
}

export function mapStyle(now: Look, own: Own): StyleSpecification {
  const { night } = now;
  const tone = TONES[night ? "night" : "day"];
  const colored = (level: ExpressionSpecification) => {
    const [first, ...others] = about.classes.map((c) => (night ? c.darkColor : c.color));
    return expression(["step", level, first, ...others.flatMap((color, i) => [i + 1, color])]);
  };
  const visible = Object.fromEntries(opacities(now).map(([layer, property, value]) => [layer, { [property]: value }]));
  const geojson = (data: Shapes): GeoJSONSourceSpecification => ({ type: "geojson", data });
  const text = { "text-font": font, "text-size": 12.5 };
  const halo = { "text-halo-color": tone.page, "text-halo-width": 1.6 };
  const base = { source: "base" };
  const walk = { source: "walk" };
  const relief: RasterDEMSourceSpecification = { type: "raster-dem", tiles: ["relief://{z}/{x}/{y}"], tileSize: 256, maxzoom: 13, encoding: "terrarium" };

  const layers: LayerSpecification[] = [
    { id: "page", type: "background", paint: { "background-color": tone.page } },
    {
      id: "green",
      type: "fill",
      ...base,
      "source-layer": "landcover",
      filter: ["any", ["==", ["get", "class"], "wood"], ["==", ["get", "subclass"], "park"]],
      paint: { "fill-color": tone.green },
    },
    {
      id: "shade",
      type: "hillshade",
      source: "shade",
      paint: { "hillshade-exaggeration": zoomed(1, 12, 0.7, 15, 0.45), "hillshade-shadow-color": tone.shadow, "hillshade-highlight-color": tone.light, "hillshade-accent-color": tone.cliff },
    },
    { id: "water", type: "fill", ...base, "source-layer": "water", paint: { "fill-color": tone.water } },
    {
      id: "small-roads",
      type: "line",
      ...base,
      "source-layer": "transportation",
      minzoom: 13,
      filter: ["match", ["get", "class"], ["minor", "service", "track", "path"], true, false],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": tone.road, "line-width": zoomed(1.6, 13, 0.4, 15, 3, 18, 16) },
    },
    {
      id: "roads",
      type: "line",
      ...base,
      "source-layer": "transportation",
      filter: ["match", ["get", "class"], ["motorway", "trunk", "primary", "secondary", "tertiary"], true, false],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": tone.road, "line-width": zoomed(1.6, 11, 0.8, 14, 3.5, 18, 26) },
    },
    {
      id: "dots",
      type: "circle",
      ...walk,
      "source-layer": "dots",
      paint: {
        ...visible["dots"],
        "circle-color": colored(home),
        "circle-radius": zoomed(2, 10, ["max", 0.6, ["*", ["get", "r"], 0.021]], 14, ["max", 1.4, ["*", ["get", "r"], 0.3]], 18, ["max", 1.4, ["*", ["get", "r"], 4.8]]),
      },
    },
    { id: "blocks", type: "fill-extrusion", ...walk, "source-layer": "homes", paint: { "fill-extrusion-opacity": 0.95, "fill-extrusion-color": colored(home), "fill-extrusion-height": ["get", "tall"] } },
    {
      id: "streets",
      type: "line",
      ...walk,
      "source-layer": "streets",
      minzoom: HOUSE_ZOOM,
      layout: { "line-cap": "round" },
      paint: { ...visible["streets"], "line-color": colored(steep), "line-width": zoomed(1.5, 14, 0.8, 16, 2, 18, 5) },
    },
    {
      id: "street-names",
      type: "symbol",
      ...base,
      "source-layer": "transportation_name",
      minzoom: 15,
      layout: { ...text, "text-size": 12, "symbol-placement": "line", "text-field": latin },
      paint: { ...halo, "text-color": tone.label },
    },
    {
      id: "parks",
      type: "symbol",
      ...base,
      "source-layer": "poi",
      minzoom: 14.5,
      filter: ["all", ["==", ["get", "class"], "park"], ["<", ["get", "rank"], 12]],
      layout: { ...text, "text-field": latin, "text-max-width": 8 },
      paint: { ...halo, "text-color": tone.label },
    },
    {
      id: "metro",
      type: "symbol",
      ...base,
      "source-layer": "poi",
      minzoom: 13,
      filter: ["==", ["get", "subclass"], "subway"],
      layout: { ...text, "text-field": expression(["concat", "Ⓜ ", latin]), "text-max-width": 20 },
      paint: { ...halo, "text-color": tone.ink },
    },
    {
      id: "areas",
      type: "symbol",
      source: "areas",
      maxzoom: 14.5,
      layout: { ...text, "text-size": zoomed(1, 11, 12.5, 14, 15), "text-field": ["get", "name"], "text-padding": 6 },
      paint: { ...halo, "text-color": tone.ink },
    },
    {
      id: "route-edge",
      type: "line",
      source: "route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": tone.page, "line-width": zoomed(1.5, 12, 5, 16, 9, 18, 13) },
    },
    {
      id: "route",
      type: "line",
      source: "route",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": colored(steep), "line-width": zoomed(1.5, 12, 2.5, 16, 5, 18, 8) },
    },
    // Houses hide a line on the ground, and dots lie over them.
    {
      id: "route-dots",
      type: "circle",
      source: "route",
      filter: ["==", ["geometry-type"], "Point"],
      paint: { "circle-color": colored(steep), "circle-radius": zoomed(1, 13, 1.5, 15, 3, 18, 5.5), "circle-stroke-color": tone.ink, "circle-stroke-width": 1 },
    },
    { id: "chosen-block", type: "fill-extrusion", source: "chosen", filter: ["has", "tall"], paint: { "fill-extrusion-color": tone.ink, "fill-extrusion-height": ["+", ["get", "tall"], 1] } },
    { id: "chosen", type: "line", source: "chosen", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": tone.ink, "line-width": zoomed(1.5, 14, 1, 18, 2.5) } },
    {
      id: "places",
      type: "circle",
      source: "places",
      paint: { "circle-radius": 4, "circle-color": tone.ink, "circle-stroke-color": tone.page, "circle-stroke-width": 2 },
    },
    {
      id: "place-names",
      type: "symbol",
      source: "places",
      layout: { ...text, "text-field": ["get", "label"], "text-anchor": "top", "text-offset": [0, 0.6] },
      paint: { ...halo, "text-color": tone.ink },
    },
    { id: "saved", type: "circle", source: "saved", paint: { "circle-radius": 10, "circle-color": tone.ink, "circle-stroke-color": tone.page, "circle-stroke-width": 2 } },
    {
      id: "saved-numbers",
      type: "symbol",
      source: "saved",
      layout: { ...text, "text-field": ["get", "number"], "text-allow-overlap": true, "icon-allow-overlap": true },
      paint: { "text-color": tone.page },
    },
  ];

  return {
    version: 8,
    transition: { duration: 0, delay: 0 }, // the ground keeps a picture of its tiles, and a fade would leave it half done
    terrain: { source: "relief", exaggeration: HILLS_TIMES },
    sky: { "sky-color": tone.page, "horizon-color": tone.page, "fog-color": tone.page, "sky-horizon-blend": 0.5, "horizon-fog-blend": 0.6, "fog-ground-blend": 0.75 },
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {
      relief,
      shade: relief, // MapLibre asks for a source of its own
      base: { type: "vector", url: "https://tiles.openfreemap.org/planet" },
      walk: { type: "vector", url: `pmtiles://${location.origin}${file("walk.pmtiles")}` },
      areas: geojson({
        type: "FeatureCollection",
        features: about.areas.map(({ name, at }) => ({ type: "Feature", geometry: { type: "Point", coordinates: at }, properties: { name } })),
      }),
      ...Object.fromEntries(Object.entries(own).map(([id, data]) => [id, geojson(data)])),
    },
    layers,
  };
}
