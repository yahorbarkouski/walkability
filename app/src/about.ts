export type Box = [west: number, south: number, east: number, north: number];
export type About = {
  city: string;
  longestRoundTrip: number;
  /** Metres. The slope of a shorter stretch says little. */
  slopeOver: number;
  bbox: Box;
  /** The part of the city to show first. */
  start: Box;
  destinations: { key: string; label: string; everyday: string | null }[];
  classes: { upto: number | null; climbUpto: number | null; slopeUpto: number | null; label: string; color: string; darkColor: string }[];
  areas: { name: string; at: Position; shares: number[] }[];
  relief: { from: Position; step: Position; columns: number; rows: number };
};
export type Position = [lon: number, lat: number];

/** The first city opens when the address names none. Shares are of its houses in each class. */
export const cities: { id: string; name: string; shares: number[] }[] = await (await fetch("/map/cities.json")).json();
export const city = cities.find((c) => c.id === location.pathname.split("/")[1]) ?? cities[0]!;
export const file = (name: string) => `/map/${city.id}/${name}`;
export const about: About = await (await fetch(file("about.json"))).json();

export const classIn = (value: number, limit: "upto" | "climbUpto" | "slopeUpto") =>
  about.classes.findIndex((c) => c[limit] === null || value < c[limit]);
export const labelOf = (level: number) => about.classes[level]!.label;
export const colorOf = (level: number) => `var(--level-${level})`;

about.classes.forEach((c, i) => document.documentElement.style.setProperty(`--level-${i}`, `light-dark(${c.color}, ${c.darkColor})`));
