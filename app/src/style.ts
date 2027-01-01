import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";
import { about } from "./about";

export const HOUSE_ZOOM = 14; // from here on, tiles carry every house and street with its explanation

export type Look = {
  night: boolean;
  /** Classes to show, all of them when empty. */
  picked: Set<number>;
  /** A house or street is chosen, so the others step back. */
  quiet: boolean;
};
export type Shapes = GeoJSONSourceSpecification["data"];
export type Own = Record<"chosen" | "route" | "places" | "saved" | "spot", Shapes>;

const TONES = {
  day: { page: "#fafafa", green: "#f2f3f1", water: "#e4e8ea", road: "#ebebeb", building: "#ececec", ink: "#0a0a0a", label: "#6b6b6b" },
  night: { page: "#0a0a0a", green: "#0f1110", water: "#17191b", road: "#1d1d1d", building: "#1a1a1a", ink: "#f8f8f8", label: "#9a9a9a" },
};

const expression = (value: unknown) => value as ExpressionSpecification;
const zoomed = (base: number, ...stops: (number | unknown)[]) => expression(["interpolate", ["exponential", base], ["zoom"], ...stops]);
const font = ["Noto Sans Regular"];
const latin = expression(["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]]);
const home = expression(["floor", ["/", ["get", "h"], 100]]);
const steep = expression(["get", "steep"]);

/** How visible houses and streets are. It changes with what is picked and chosen, everything else in the style does not. */
export function opacities({ picked, quiet }: Look): [layer: string, property: string, value: ExpressionSpecification][] {
  const only = (level: ExpressionSpecification, shown: number) => expression(picked.size ? ["case", ["in", level, ["literal", [...picked]]], shown, 0] : shown);
  return [
    ["dots", "circle-opacity", only(home, quiet ? 0.35 : 0.9)],
    ["homes", "fill-opacity", only(home, quiet ? 0.3 : 0.75)],
    ["streets", "line-opacity", zoomed(1, 14.2, 0, 15, picked.size ? 0 : quiet ? 0.25 : 1)],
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
    { id: "buildings", type: "fill", ...base, "source-layer": "building", minzoom: HOUSE_ZOOM, paint: { "fill-color": tone.building } },
    {
      id: "dots",
      type: "circle",
      ...walk,
      "source-layer": "dots",
      maxzoom: HOUSE_ZOOM,
      paint: {
        ...visible["dots"],
        "circle-color": colored(home),
        "circle-radius": zoomed(2, 10, ["max", 0.6, ["*", ["get", "r"], 0.021]], 14, ["max", 1.4, ["*", ["get", "r"], 0.3]]),
      },
    },
    { id: "homes", type: "fill", ...walk, "source-layer": "homes", minzoom: HOUSE_ZOOM, paint: { ...visible["homes"], "fill-color": colored(home) } },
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
    { id: "spot", type: "circle", source: "spot", paint: { "circle-radius": 6, "circle-color": tone.ink, "circle-stroke-color": tone.page, "circle-stroke-width": 2.5 } },
  ];

  return {
    version: 8,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {
      base: { type: "vector", url: "https://tiles.openfreemap.org/planet" },
      walk: { type: "vector", url: `pmtiles://${location.origin}/map/walk.pmtiles` },
      areas: geojson({
        type: "FeatureCollection",
        features: about.areas.map(({ name, at }) => ({ type: "Feature", geometry: { type: "Point", coordinates: at }, properties: { name } })),
      }),
      ...Object.fromEntries(Object.entries(own).map(([id, data]) => [id, geojson(data)])),
    },
    layers,
  };
}
