import { about, file, type Position } from "./about";

/** The height of the ground anywhere in the city. The file is described in engine/src/main.rs, `relief`. */
export async function loadGround(): Promise<(at: Position) => number> {
  const { from, step, columns, rows } = about.relief;
  const packed = (await fetch(file("relief.bin"))).body!;
  const steps = new Int16Array(await new Response(packed.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
  const heights = new Float32Array(steps.length);
  let height = 0;
  for (let i = 0; i < steps.length; i++) heights[i] = (height += steps[i]!) / 2;

  return ([lon, lat]) => {
    const x = Math.min(columns - 1.001, Math.max(0, (lon - from[0]) / step[0]));
    const y = Math.min(rows - 1.001, Math.max(0, (from[1] - lat) / step[1]));
    const [c, r] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [x - c, y - r];
    const i = r * columns + c;
    const above = heights[i]! * (1 - fx) + heights[i + 1]! * fx;
    const below = heights[i + columns]! * (1 - fx) + heights[i + columns + 1]! * fx;
    return above * (1 - fy) + below * fy;
  };
}
