import { about, file, type Position } from "./about";

const LEVELS_OFF_M = 4000;

/** The height of the ground anywhere in the city. Past the edge of the file, which is described in engine/src/main.rs (`relief`), the land levels off. */
export async function loadGround(): Promise<(at: Position) => number> {
  const { from, step, columns, rows } = about.relief;
  const packed = (await fetch(file("relief.bin"))).body!;
  const steps = new Int16Array(await new Response(packed.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const heights = new Float32Array(steps.length);
  let height = 0;
  for (let i = 0; i < steps.length; i++) heights[i] = (height += steps[i]!) / 2;

  const lowest = heights.reduce((a, b) => Math.min(a, b));
  const gridMetres = step[1] * 111_320;

  return ([lon, lat]) => {
    const [exactX, exactY] = [(lon - from[0]) / step[0], (from[1] - lat) / step[1]];
    const x = Math.min(columns - 1.001, Math.max(0, exactX));
    const y = Math.min(rows - 1.001, Math.max(0, exactY));
    const left = Math.max(0, 1 - (Math.hypot(exactX - x, exactY - y) * gridMetres) / LEVELS_OFF_M);
    const [c, r] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [x - c, y - r];
    const i = r * columns + c;
    const above = heights[i]! * (1 - fx) + heights[i + 1]! * fx;
    const below = heights[i + columns]! * (1 - fx) + heights[i + columns + 1]! * fx;
    return lowest + (above * (1 - fy) + below * fy - lowest) * left;
  };
}

const SIDE = 256;

/** A map tile of heights, written into the colours of a picture the way MapLibre reads them ("terrarium"). */
export async function heightPicture(heightAt: (at: Position) => number, [z, x, y]: [number, number, number]): Promise<ArrayBuffer> {
  const canvas = new OffscreenCanvas(SIDE, SIDE);
  const pen = canvas.getContext("2d")!;
  const image = pen.createImageData(SIDE, SIDE);
  for (let row = 0; row < SIDE; row++) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + (row + 0.5) / SIDE)) / 2 ** z))) * 180) / Math.PI;
    for (let column = 0; column < SIDE; column++) {
      const lon = ((x + (column + 0.5) / SIDE) / 2 ** z) * 360 - 180;
      const value = Math.round((heightAt([lon, lat]) + 32768) * 256);
      image.data.set([value >> 16, (value >> 8) & 255, value & 255, 255], (row * SIDE + column) * 4);
    }
  }
  pen.putImageData(image, 0, 0);
  return (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer();
}
