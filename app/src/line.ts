import { about, colorOf } from "./about";
import { $, h } from "./dom";
import type { Spot } from "./walk";

const SAMPLES = 200;
const TALL = 100; // units of the drawing, which stretches to the size of its box
const LEAST_RANGE_METRES = 60; // so that a flat walk looks flat
const MORPH_MS = 280;
const STROLL_MS = 16_000;
const calm = matchMedia("(prefers-reduced-motion: reduce)");

type Sample = { height: number; level: number | null };
type Name = [text: string, share: number];

const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
svg.setAttribute("viewBox", `0 0 ${SAMPLES - 1} ${TALL}`);
svg.setAttribute("preserveAspectRatio", "none");
const dot = h("i", { className: "dot" });
const names = h("div", { className: "names" });
const box = h("div", { className: "drawing" }, svg, dot);
$("#line").append(box, names);

let drawn: number[] = Array(SAMPLES).fill(TALL / 2);
let frame = 0;
let stroll = 0;

function paint(levels: (number | null)[]) {
  const paths: SVGPathElement[] = [];
  let start = 0;
  for (let i = 1; i < SAMPLES; i++) {
    if (i < SAMPLES - 1 && levels[i + 1] === levels[start + 1]) continue;
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const points = drawn.slice(start, i + 1).map((y, n) => `${start + n} ${y.toFixed(2)}`);
    path.setAttribute("d", `M${points.join("L")}`);
    const level = levels[start + 1];
    path.style.stroke = level == null ? "currentColor" : colorOf(level);
    paths.push(path);
    start = i;
  }
  svg.replaceChildren(...paths);
}

function draw(samples: Sample[], labels: Name[]) {
  cancelAnimationFrame(frame);
  cancelAnimationFrame(stroll);
  const heights = samples.map((s) => s.height);
  const [low, high] = [Math.min(...heights), Math.max(...heights)];
  const range = Math.max(LEAST_RANGE_METRES, high - low);
  const middle = (low + high) / 2;
  const goal = heights.map((height) => TALL / 2 - ((height - middle) / range) * (TALL - 10));
  const levels = samples.map((s) => s.level);
  const from = drawn;
  const began = performance.now();
  const step = (now: number) => {
    const t = calm.matches ? 1 : Math.min(1, Math.max(0, now - began) / MORPH_MS);
    const eased = 1 - (1 - t) ** 3;
    drawn = goal.map((y, i) => from[i]! + (y - from[i]!) * eased);
    paint(levels);
    if (t < 1) frame = requestAnimationFrame(step);
  };
  step(began);
  names.replaceChildren(...labels.map(([text, share]) => h("span", { style: { "--share": String(share) } }, text)));
  dot.hidden = true;
  box.onpointermove = box.onpointerdown = box.onpointerleave = null;
}

function place(share: number) {
  const at = share * (SAMPLES - 1);
  const i = Math.min(SAMPLES - 2, Math.floor(at));
  const y = drawn[i]! + (drawn[i + 1]! - drawn[i]!) * (at - i);
  dot.style.left = `${share * 100}%`;
  dot.style.top = `${y}%`;
  dot.hidden = false;
}

/** The cross-section of the city. Somebody walks along it, slower where it is steep. */
export function drawSkyline() {
  const { heights, metres, names } = about.skyline;
  const at = (share: number) => {
    const x = share * (heights.length - 1);
    const i = Math.min(heights.length - 2, Math.floor(x));
    return heights[i]! + (heights[i + 1]! - heights[i]!) * (x - i);
  };
  const samples = Array.from({ length: SAMPLES }, (_, i) => at(i / (SAMPLES - 1)));
  draw(samples.map((height) => ({ height, level: null })), names);
  $("#line").ariaLabel = `${about.region} from the side: ${names.map(([name]) => name).join(", ")}`;

  const effort = [0];
  for (let i = 1; i < SAMPLES; i++) effort.push(effort[i - 1]! + 1 + Math.abs(samples[i]! - samples[i - 1]!) / (metres / SAMPLES) / 0.12);
  const whole = effort.at(-1)!;
  const walk = (now: number) => {
    const there = (now % (2 * STROLL_MS)) / STROLL_MS;
    const done = (there < 1 ? there : 2 - there) * whole;
    const i = Math.max(1, effort.findIndex((e) => e >= done));
    place((i - 1 + (done - effort[i - 1]!) / (effort[i]! - effort[i - 1]!)) / (SAMPLES - 1));
    stroll = requestAnimationFrame(walk);
  };
  if (!calm.matches) stroll = requestAnimationFrame(walk);
}

/** The height of a walk home. Pointing at it tells how steep it is there, and `look` gets the same point for the map. */
export function drawWalk(spots: Spot[], from: string, to: string, look: (spot: Spot | null) => void) {
  const whole = spots.at(-1)!.metres;
  const nextAt = (metres: number) => Math.max(1, spots.findIndex((s) => s.metres >= metres));
  const samples = Array.from({ length: SAMPLES }, (_, n) => {
    const metres = Math.min(whole, (n / (SAMPLES - 1)) * whole);
    const i = nextAt(metres);
    const [a, b] = [spots[i - 1]!, spots[i]!];
    const share = b.metres > a.metres ? (metres - a.metres) / (b.metres - a.metres) : 0;
    return { height: a.height + (b.height - a.height) * share, level: b.level };
  });
  const labels: Name[] = [[from, 0], [to, 1]];
  draw(samples, labels);
  $("#line").ariaLabel = `The way back from ${from}, ${Math.round(whole)} m long`;

  const said = [...names.children];
  box.onpointermove = box.onpointerdown = (event) => {
    const { left, width } = box.getBoundingClientRect();
    const share = Math.min(1, Math.max(0, (event.clientX - left) / width));
    const spot = spots[nextAt(share * whole)]!;
    const away = Math.round((whole - share * whole) / 10) * 10;
    const slope = Math.round(Math.abs(spot.slope));
    place(share);
    names.replaceChildren(h("span", { style: { "--share": String(share) } }, `${slope < 1 ? "flat" : `${slope}% ${spot.slope > 0 ? "up" : "down"}`}, ${away} m to go`));
    look(spot);
  };
  box.onpointerleave = () => {
    names.replaceChildren(...said);
    dot.hidden = true;
    look(null);
  };
}
