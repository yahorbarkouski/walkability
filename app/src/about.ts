/** What the app needs to draw the walk home to a house: where its street meets the network, how far its door is above that, and the kind of place the walk starts from. */
export type Walk = { node: number; up: number; from: number };
export type Home = { at: Position; level: number; walk: Walk };
export type Box = [west: number, south: number, east: number, north: number];
export type About = {
  city: string;
  longestRoundTrip: number;
  bbox: Box;
  /** The part of the city to show first. */
  start: Box;
  destinations: { key: string; label: string; everyday: string | null }[];
  classes: { upto: number | null; climbUpto: number | null; slopeUpto: number | null; label: string; color: string; darkColor: string }[];
  areas: { name: string; at: Position; shares: number[]; home: Home }[];
  examples: (Home & { street: string })[];
  relief: { from: Position; step: Position; columns: number; rows: number };
};
export type Position = [lon: number, lat: number];

/** The first city opens when the address names none. */
export const cities: { id: string; name: string }[] = await (await fetch("/map/cities.json")).json();
export const city = cities.find((c) => c.id === location.pathname.split("/")[1]) ?? cities[0]!;
export const file = (name: string) => `/map/${city.id}/${name}`;
export const about: About = await (await fetch(file("about.json"))).json();

export const classIn = (value: number, limit: "upto" | "climbUpto" | "slopeUpto") =>
  about.classes.findIndex((c) => c[limit] === null || value < c[limit]);
export const labelOf = (level: number) => about.classes[level]!.label;
export const colorOf = (level: number) => `var(--level-${level})`;

about.classes.forEach((c, i) => document.documentElement.style.setProperty(`--level-${i}`, `light-dark(${c.color}, ${c.darkColor})`));
