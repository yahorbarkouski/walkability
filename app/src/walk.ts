import { PMTiles } from "pmtiles";
import { about, classIn, type Position } from "./about";

/** A point on the way home. `level` is how steep the stretch that leads to it is. */
export type Spot = { at: Position; height: number; metres: number; level: number; slope: number };
type Step = { at: Position; height: number; stairs: boolean };
type Tile = { next: Uint32Array[]; x: Uint16Array; y: Uint16Array; height: Uint16Array; stairs: Uint8Array };

const ZOOM = 14;
const NOWHERE = 0xffffffff;
const SLOPE_OVER_METRES = 40; // the slope of a shorter stretch says little

const archive = new PMTiles(`${location.origin}/map/routes.pmtiles`);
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

/** The easiest walk from a point of the network to the nearest place of one kind. */
async function follow(node: number, destination: string): Promise<Step[]> {
  const kind = about.destinations.findIndex((d) => d.key === destination);
  let [x, y, i] = [Math.floor(node / 2 ** 34), Math.floor(node / 2 ** 20) % 2 ** 14, node % 2 ** 20];
  const steps: Step[] = [];
  for (;;) {
    const tile = await (tiles[`${x}/${y}`] ??= read(x, y));
    const side = 2 ** ZOOM;
    const lon = ((x + tile.x[i]! / 65536) / side) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + tile.y[i]! / 65536)) / side))) * 180) / Math.PI;
    steps.push({ at: [lon, lat], height: tile.height[i]! / 10, stairs: ((tile.stairs[i]! >> kind) & 1) === 1 });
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

/** The same walk in the direction that people feel most: from the place back home. */
export async function wayHome(node: number, destination: string, door?: { at: Position; up: number }): Promise<Spot[]> {
  const steps = await follow(node, destination);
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
    const [a, b] = [Math.max(0, middle - SLOPE_OVER_METRES / 2), Math.min(whole, middle + SLOPE_OVER_METRES / 2)];
    const slope = b - a > 1 ? ((heightAt(b) - heightAt(a)) / (b - a)) * 100 : 0;
    const level = step.stairs ? about.classes.length - 1 : classIn(Math.abs(slope), "slopeUpto");
    return { at: step.at, height: step.height, metres: metres[i]!, level, slope };
  });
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
