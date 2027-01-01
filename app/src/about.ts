export type About = {
  region: string;
  longestRoundTrip: number;
  bbox: [number, number, number, number];
  destinations: { key: string; label: string; everyday: string | null }[];
  classes: { upto: number | null; climbUpto: number | null; slopeUpto: number | null; label: string; color: string; darkColor: string }[];
  areas: { name: string; at: Position; shares: number[] }[];
  skyline: { metres: number; heights: number[]; names: [name: string, share: number][] };
};
export type Position = [lon: number, lat: number];

export const about: About = await (await fetch("/map/about.json")).json();

export const classIn = (value: number, limit: "upto" | "climbUpto" | "slopeUpto") =>
  about.classes.findIndex((c) => c[limit] === null || value < c[limit]);
export const labelOf = (level: number) => about.classes[level]!.label;
export const colorOf = (level: number) => `var(--level-${level})`;

about.classes.forEach((c, i) => document.documentElement.style.setProperty(`--level-${i}`, `light-dark(${c.color}, ${c.darkColor})`));
