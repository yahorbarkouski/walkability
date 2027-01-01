import { PMTiles } from "pmtiles";
import { about, classIn, file, type Position } from "./about";

/** A point on a walk. `level` is how steep the stretch that leads to it is. */
export type Spot = { at: Position; height: number; metres: number; level: number; slope: number };
type Step = { at: Position; height: number; stairs: boolean };
type Tile = { next: Uint32Array[]; x: Uint16Array; y: Uint16Array; height: Uint16Array; stairs: Uint8Array };

const ZOOM = 14;
const NOWHERE = 0xffffffff;

const archive = new PMTiles(`${location.origin}${file("routes.pmtiles")}`);
const tiles: Record<string, Promise<Tile>> = {};

/** The layout of a tile is described in engine/src/routes.rs. */
async function read(x: number, y: number): Promise<Tile> {
  const { data } = (await archive.getZxy(ZOOM, x, y))!;
  const count = new DataView(data).getUint32(0, true);
  let from = 4;
  const column = <T>(kind: { new (data: ArrayBuffer, from: number, count: number): T; BYTES_PER_ELEMENT: number }) => {
    const values = new kind(data, from, count);
    from += count * kind.BYTES_PER_ELEMENT;
    return values;
  };
  const next = about.destinations.map(() => column(Uint32Array));
  return { next, x: column(Uint16Array), y: column(Uint16Array), height: column(Uint16Array), stairs: column(Uint8Array) };
}

const positionOf = (x: number, y: number, tile: Tile, i: number): Position => {
  const side = 2 ** ZOOM;
  const lon = ((x + tile.x[i]! / 65536) / side) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + tile.y[i]! / 65536)) / side))) * 180) / Math.PI;
  return [lon, lat];
};

/** The easiest walk from a point of the network to the nearest place of one kind. */
async function follow(node: number, kind: number): Promise<Step[]> {
  let [x, y, i] = [Math.floor(node / 2 ** 34), Math.floor(node / 2 ** 20) % 2 ** 14, node % 2 ** 20];
  const steps: Step[] = [];
  for (;;) {
    const tile = await (tiles[`${x}/${y}`] ??= read(x, y));
    steps.push({ at: positionOf(x, y, tile, i), height: tile.height[i]! / 10, stairs: ((tile.stairs[i]! >> kind) & 1) === 1 });
    const next = tile.next[kind]![i]!;
    if (next === NOWHERE) return [];
    const to = [x + ((next >>> 24) & 3) - 1, y + ((next >>> 26) & 3) - 1, next & 0xffffff] as const;
    if (to[0] === x && to[1] === y && to[2] === i) return steps;
    [x, y, i] = to;
  }
}

export function metresBetween([lon, lat]: Position, [toLon, toLat]: Position) {
  const shrink = Math.cos((((lat + toLat) / 2) * Math.PI) / 180);
  return 111_320 * Math.hypot((toLon - lon) * shrink, toLat - lat);
}

/** The same walk in the other direction, from the place back home. */
export async function wayHome(node: number, kind: number, door?: { at: Position; up: number }): Promise<Spot[]> {
  const steps = await follow(node, kind);
  if (steps.length === 0) return [];
  if (door) steps.unshift({ at: door.at, height: steps[0]!.height + door.up, stairs: false });
  steps.reverse();
  const metres = [0];
  for (let i = 1; i < steps.length; i++) metres.push(metres[i - 1]! + metresBetween(steps[i - 1]!.at, steps[i]!.at));
  const whole = metres.at(-1)!;
  const heightAt = (at: number) => {
    const i = Math.max(1, metres.findIndex((m) => m >= at));
    const [a, b] = [metres[i - 1]!, metres[i]!];
    const share = b > a ? (at - a) / (b - a) : 0;
    return steps[i - 1]!.height * (1 - share) + steps[i]!.height * share;
  };
  return steps.map((step, i) => {
    const middle = i === 0 ? 0 : (metres[i - 1]! + metres[i]!) / 2;
    const [a, b] = [Math.max(0, middle - about.slopeOver / 2), Math.min(whole, middle + about.slopeOver / 2)];
    const slope = b - a > 1 ? ((heightAt(b) - heightAt(a)) / (b - a)) * 100 : 0;
    const level = step.stairs ? about.classes.length - 1 : classIn(Math.abs(slope), "slopeUpto");
    return { at: step.at, height: step.height, metres: metres[i]!, level, slope };
  });
}

/** A walk home, or the walk from home when that one climbs more. */
export function harderWay(home: Spot[]): Spot[] {
  const whole = home.at(-1)!.metres;
  const leave = home.map((_, i) => {
    const [spot, stretch] = [home.at(-1 - i)!, home.at(-i)!];
    return { ...spot, metres: whole - spot.metres, level: stretch.level, slope: -stretch.slope };
  });
  const climb = (spots: Spot[]) => spots.reduce((sum, s, i) => sum + Math.max(0, s.height - (spots[i - 1] ?? s).height), 0);
  return climb(leave) > climb(home) ? leave : home;
}

/** Points along a walk, the same distance from each other. */
export function paces(spots: Spot[], apart: number): { level: number; at: Position }[] {
  const all: { level: number; at: Position }[] = [];
  for (let i = 1; i < spots.length; i++) {
    const [a, b] = [spots[i - 1]!, spots[i]!];
    for (let metres = all.length * apart; metres <= b.metres && b.metres > a.metres; metres += apart) {
      const share = (metres - a.metres) / (b.metres - a.metres);
      all.push({ level: b.level, at: [a.at[0] + share * (b.at[0] - a.at[0]), a.at[1] + share * (b.at[1] - a.at[1])] });
    }
  }
  return all;
}

/** Neighbouring stretches of the same steepness, each with the point where it starts. */
export function stretches(spots: Spot[]): { level: number; spots: Spot[] }[] {
  const runs: { level: number; spots: Spot[] }[] = [];
  for (let i = 1; i < spots.length; i++) {
    const spot = spots[i]!;
    const last = runs.at(-1);
    if (last?.level === spot.level) last.spots.push(spot);
    else runs.push({ level: spot.level, spots: [spots[i - 1]!, spot] });
  }
  return runs;
}
