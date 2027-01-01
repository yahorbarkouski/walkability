import { about, type Position } from "./about";
import { $, h } from "./dom";
import { loadGround } from "./ground";
import type { Spot } from "./walk";

// The ground around a walk home, drawn as lines across it, and somebody walking home over it.

const [ROWS, COLUMNS] = [38, 120];
const TILT = 0.4; // how much of the depth is seen: 0 from the side, 1 from above
const RISE = 2.4; // heights are stretched this much, so that hills can be told from flat ground
const TALLEST = 0.42; // share of the picture kept for what stands above its back edge
const HEADROOM = 30; // pixels for the words over somebody at the very top
const BEHIND = 0.25; // how much of the walk shows through a hill in front of it
const LEAST_REACH = 300; // metres from the middle to the edge, so that a short walk keeps its surroundings
const MORPH_MS = 280;
const SWAY = 0.32; // radians to each side
const SWAY_MS = 16_000;
const TURN = 1.1; // radians that the pointer turns it by
const [SHORTEST_MS, LONGEST_MS] = [3500, 8000];
const REST_MS = 1800; // at home, before the next walk starts
const NOTICED_METRES = 3;

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const night = matchMedia("(prefers-color-scheme: dark)");
const ground = loadGround();

type Steps = { moved?: (at: Position) => void; arrived?: () => void };
type Scene = { spots: Spot[]; middle: Position; reach: number; away: number; climbed: number[]; effort: number[]; lasts: number; began: number };

const canvas = h("canvas", { ariaHidden: "true" });
const pen = canvas.getContext("2d")!;
$("#hill").prepend(canvas);

let heightAt: (at: Position) => number;
let scene: Scene | undefined;
let shown = new Float32Array(ROWS * COLUMNS); // heights on screen, in pixels
let before = shown;
let changed = 0;
let turned = 0;
let wanted = 0;
let frame = 0;
let told: Steps = {};
let wordsAt = 0;
let asked = 0;

const mix = (a: number, b: number, share: number) => a + (b - a) * share;
const ease = (t: number) => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

/** Shows the ground around a walk home and sends somebody over it, again and again, telling where they are and when they get home. */
export async function showWalk(spots: Spot[], steps: Steps = {}) {
  const mine = ++asked;
  heightAt = await ground;
  if (mine !== asked) return;
  const [lons, lats] = [spots.map((s) => s.at[0]), spots.map((s) => s.at[1])];
  const middle: Position = [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
  const flat = (at: Position) => metresFrom(middle, at);
  const reach = Math.max(LEAST_REACH, 1.35 * Math.max(...spots.map((s) => Math.hypot(...flat(s.at)))));
  // The higher end of the walk goes to the back, so that the slope faces the reader.
  const [first, last] = [spots[0]!, spots.at(-1)!];
  const [low, high] = first.height <= last.height ? [first, last] : [last, first];
  const [x, y] = [flat(high.at)[0] - flat(low.at)[0], flat(high.at)[1] - flat(low.at)[1]];
  const away = Math.atan2(y, x) - Math.PI / 3;
  const [climbed, effort] = [[0], [0]];
  for (let i = 1; i < spots.length; i++) {
    const rise = Math.max(0, spots[i]!.height - spots[i - 1]!.height);
    climbed.push(climbed[i - 1]! + rise);
    effort.push(effort[i - 1]! + spots[i]!.metres - spots[i - 1]!.metres + 8 * rise);
  }
  before = shown.slice();
  changed = performance.now();
  scene = { spots, middle, reach, away, climbed, effort, lasts: Math.min(LONGEST_MS, Math.max(SHORTEST_MS, effort.at(-1)! * 5)), began: changed + MORPH_MS };
  told = steps;
  cancelAnimationFrame(frame);
  draw(changed);
}

export function hideHill() {
  asked++;
  cancelAnimationFrame(frame);
  scene = undefined;
}

function metresFrom([lon, lat]: Position, at: Position): [east: number, north: number] {
  return [(at[0] - lon) * 111_320 * Math.cos((lat * Math.PI) / 180), (at[1] - lat) * 111_320];
}

function draw(now: number) {
  if (!scene) return;
  const { spots, middle, reach, away, climbed, effort, lasts } = scene;
  const [width, height] = [canvas.clientWidth, canvas.clientHeight];
  const sharp = devicePixelRatio;
  if (canvas.width !== Math.round(width * sharp) || canvas.height !== Math.round(height * sharp)) {
    canvas.width = Math.round(width * sharp);
    canvas.height = Math.round(height * sharp);
  }
  pen.setTransform(sharp, 0, 0, sharp, 0, 0);
  pen.clearRect(0, 0, width, height);
  const [ink, page] = night.matches ? ["#f8f8f8", "#0a0a0a"] : ["#0a0a0a", "#fafafa"];
  const colors = about.classes.map((c) => (night.matches ? c.darkColor : c.color));

  turned += (wanted - turned) * 0.12;
  const turn = away + turned + (calm.matches ? 0 : SWAY * Math.sin((now / SWAY_MS) * 2 * Math.PI));
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const scale = width / 2 / reach;
  const top = HEADROOM + TALLEST * (height - HEADROOM); // where the back edge lies when its ground is the lowest
  const depth = (height - top) / (2 * TILT * scale); // metres from the middle to the front and to the back
  const [lonMetres, latMetres] = [111_320 * Math.cos((middle[1] * Math.PI) / 180), 111_320];
  const at = (across: number, back: number): Position => [middle[0] + (across * cos - back * sin) / lonMetres, middle[1] + (across * sin + back * cos) / latMetres];

  // Heights under every point of the picture, from the back row to the front one.
  const goal = new Float32Array(ROWS * COLUMNS);
  let [lowest, highest] = [Infinity, -Infinity];
  for (let r = 0; r < ROWS; r++) {
    const back = depth * (1 - (2 * r) / (ROWS - 1));
    for (let c = 0; c < COLUMNS; c++) {
      const value = heightAt(at(reach * ((2 * c) / (COLUMNS - 1) - 1), back));
      goal[r * COLUMNS + c] = value;
      if (value < lowest) lowest = value;
      if (value > highest) highest = value;
    }
  }
  const rise = Math.min(RISE * scale, (top - HEADROOM) / Math.max(1, highest - lowest));
  const arriving = ease((now - changed) / MORPH_MS);
  for (let i = 0; i < goal.length; i++) shown[i] = mix(before[i]!, (goal[i]! - lowest) * rise, calm.matches ? 1 : arriving);

  const floor = (r: number) => mix(top, height - 2, r / (ROWS - 1));
  const onScreen = (spot: Spot) => {
    const [east, north] = metresFrom(middle, spot.at);
    const [across, back] = [east * cos + north * sin, north * cos - east * sin];
    const r = Math.min(ROWS - 1, Math.max(0, ((1 - back / depth) / 2) * (ROWS - 1)));
    const c = Math.min(COLUMNS - 1.001, Math.max(0, ((across / reach + 1) / 2) * (COLUMNS - 1)));
    const [r0, c0] = [Math.min(ROWS - 2, Math.floor(r)), Math.floor(c)];
    const value = (row: number) => mix(shown[row * COLUMNS + c0]!, shown[row * COLUMNS + c0 + 1]!, c - c0);
    const y = floor(r) - mix(value(r0), value(r0 + 1), r - r0);
    let hidden = false;
    for (let row = r0 + 2; row < ROWS && !hidden; row++) hidden = floor(row) - value(row) < y - 2;
    return { x: (c / (COLUMNS - 1)) * width, y, hidden };
  };

  const walked = calm.matches ? 1 : Math.min(1, Math.max(0, (now - scene.began) / lasts));
  const done = walked * effort.at(-1)!;
  const next = Math.max(1, effort.findIndex((e) => e >= done));
  const share = (done - effort[next - 1]!) / (effort[next]! - effort[next - 1]! || 1);
  const points = spots.map(onScreen);
  const [a, b] = [points[next - 1]!, points[next]!];
  const walker = { x: mix(a.x, b.x, share), y: mix(a.y, b.y, share), hidden: b.hidden };

  // Each line hides what lies behind it.
  pen.lineJoin = pen.lineCap = "round";
  pen.fillStyle = page;
  pen.strokeStyle = ink;
  pen.lineWidth = 1;
  for (let r = 0; r < ROWS; r++) {
    const line = new Path2D();
    for (let c = 0; c < COLUMNS; c++) line.lineTo((c / (COLUMNS - 1)) * width, floor(r) - shown[r * COLUMNS + c]!);
    const below = new Path2D(line);
    below.lineTo(width, 2 * height);
    below.lineTo(0, 2 * height);
    pen.fill(below);
    pen.globalAlpha = mix(0.1, 0.34, r / (ROWS - 1));
    pen.stroke(line);
    pen.globalAlpha = 1;
  }

  type Point = { x: number; y: number; hidden: boolean };
  const stroke = (from: Point, to: Point, color: string, size: number) => {
    pen.globalAlpha = from.hidden && to.hidden ? BEHIND : 1;
    pen.strokeStyle = color;
    pen.lineWidth = size;
    pen.beginPath();
    pen.moveTo(from.x, from.y);
    pen.lineTo(to.x, to.y);
    pen.stroke();
    pen.globalAlpha = 1;
  };
  const ahead = [walker, ...points.slice(next)];
  const behind = [...points.slice(0, next), walker];
  for (let i = 1; i < ahead.length; i++) stroke(ahead[i - 1]!, ahead[i]!, ink, 1.5);
  for (let i = 1; i < behind.length; i++) if (!behind[i]!.hidden) stroke(behind[i - 1]!, behind[i]!, page, 7);
  for (let i = 1; i < behind.length; i++) stroke(behind[i - 1]!, behind[i]!, colors[spots[i]!.level]!, 3);
  const end = points.at(-1)!;
  const disc = (x: number, y: number, size: number, color: string) => {
    pen.fillStyle = color;
    pen.beginPath();
    pen.arc(x, y, size, 0, 2 * Math.PI);
    pen.fill();
  };
  disc(end.x, end.y, 6, ink);
  disc(end.x, end.y, 3.5, page);
  disc(walker.x, walker.y, 7.5, page);
  disc(walker.x, walker.y, 5, ink);
  // The words stand above whatever part of the walk is over the walker.
  const near = [...points.filter((p) => Math.abs(p.x - walker.x) < 36 && p.y < walker.y), walker];
  const words = Math.min(...near.map((p) => p.y)) - 15;
  wordsAt = calm.matches || walked === 0 ? words : mix(wordsAt, words, 0.15);
  const up = mix(climbed[next - 1]!, climbed[next]!, share);
  if (up >= NOTICED_METRES) {
    pen.font = `14px ${getComputedStyle(canvas).fontFamily}`;
    pen.textAlign = walker.x > width - 70 ? "right" : walker.x < 70 ? "left" : "center";
    pen.lineWidth = 4;
    pen.strokeStyle = page;
    pen.fillStyle = ink;
    const text = `${Math.round(up)} m up`;
    pen.strokeText(text, walker.x, wordsAt);
    pen.fillText(text, walker.x, wordsAt);
  }

  if (calm.matches) return;
  const [from, to] = [spots[next - 1]!.at, spots[next]!.at];
  told.moved?.([mix(from[0], to[0], share), mix(from[1], to[1], share)]);
  if (now > scene.began + lasts + REST_MS) {
    scene.began = now;
    told.arrived?.();
  }
  frame = requestAnimationFrame(draw);
}

canvas.onpointermove = ({ offsetX }) => {
  wanted = (offsetX / canvas.clientWidth - 0.5) * 2 * TURN;
  if (calm.matches) {
    turned = wanted;
    draw(performance.now());
  }
};
canvas.onpointerleave = () => (wanted = 0);
new ResizeObserver(() => calm.matches && draw(performance.now())).observe(canvas);
night.addEventListener("change", () => calm.matches && draw(performance.now()));
