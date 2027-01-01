import type { Position } from "./about";
import { metresBetween } from "./walk";

type House = [number: string, lon: number, lat: number];
type Street = [names: string[], lon: number, lat: number, houses: House[], district: string | null];

export type Match = { label: string; at: Position; exact: boolean };

const SHOWN = 6;
const words = (text: string) =>
  text.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
/** "41/27" and "41-27" become "41 27", while "12 A" and "12a" both become "12a". */
const houseNumber = (parts: string[]) => parts.join(" ").replace(/(\D) | (?=\D)/g, "$1");

/** The position in a Google Maps link or in a pair of numbers. A link holds the pin after `!3d` and the middle of the screen after `@`. */
export function positionIn(text: string): Position | undefined {
  const number = String.raw`(-?\d{1,3}\.\d{3,})`;
  const found = [`!3d${number}!4d${number}`, `${number}(?:,|%2C|\\s)+${number}`].map((p) => text.match(new RegExp(p))).find(Boolean);
  return found ? [Number(found[2]), Number(found[1])] : undefined;
}

export async function loadStreets(url: string) {
  const streets: Street[] = await (await fetch(url)).json();
  return { find: searchIn(streets), inEnglish: translate(streets) };
}

/** An address the way people here write it, with the English name of its street when the map has one. */
function translate(streets: Street[]) {
  const named: Record<string, Street[]> = {};
  for (const street of streets) for (const name of street[0]) (named[name] ??= []).push(street);
  return (address: string, at: Position) => {
    const parts = address.split(" ");
    for (let i = parts.length; i > 0; i--) {
      const known = named[parts.slice(0, i).join(" ")];
      if (!known) continue;
      const away = ([, lon, lat]: Street) => metresBetween([lon, lat], at);
      const street = known.reduce((a, b) => (away(b) < away(a) ? b : a));
      return [street[0][0], ...parts.slice(i)].join(" ");
    }
    return address;
  };
}

export function searchIn(streets: Street[]): (query: string) => Match[] {
  const index = streets.map((street) => ({ street, names: street[0].map(words) }));

  return (query) => {
    const typed = words(query);
    const find = (wanted: string[]) =>
      index.filter(({ names }) => names.some((name) => wanted.every((w) => name.some((part) => part.startsWith(w))))).map((i) => i.street);
    const label = ([names, , , , district]: Street, house = "") => `${names[0]}${house}${district ? `, ${district}` : ""}`;

    // A house number can span several words, and some street names contain numbers, so every split is tried.
    const splits = typed.flatMap((word, i) =>
      i > 0 && /^\d/.test(word) ? [{ number: houseNumber(typed.slice(i)), written: typed.slice(i).join("/"), streets: find(typed.slice(0, i)) }] : [],
    );
    const found: Match[] = splits.flatMap(({ number, streets }) =>
      streets.flatMap((street) => {
        const house = street[3].find(([n]) => houseNumber(words(n)) === number);
        return house ? [{ label: label(street, ` ${house[0]}`), at: [house[1], house[2]] as Position, exact: true }] : [];
      }),
    );
    const asStreet = (street: Street, note = ""): Match => ({ label: label(street) + note, at: [street[1], street[2]], exact: false });
    if (typed.length) found.push(...find(typed).map((street) => asStreet(street)));
    if (found.length === 0) {
      const split = splits.find((s) => s.streets.length > 0);
      found.push(...(split?.streets ?? []).map((street) => asStreet(street, ` (no house ${split!.written} on the map)`)));
    }
    return found.slice(0, SHOWN);
  };
}
