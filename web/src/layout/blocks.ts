/**
 * Sorts the pieces of a city into square blocks, so that a pass can leave out whole blocks it cannot see. The cost per
 * frame then depends on the number of blocks, a few dozen, and not on the number of buildings.
 */
export interface Blocks {
  /** Item numbers, block after block. */
  order: Uint32Array;
  /** Block b holds order[starts[b]] .. order[starts[b + 1] - 1]. */
  starts: Uint32Array;
  /** Per block: least x and z, greatest x and z. */
  bounds: Float32Array;
}
export const BOUNDS_STRIDE = 4;

const MOST_BLOCKS = 64;
const SMALLEST = 90; // metres

/** `reach(i)` is x, z and half sizes of item i, written into a shared array. */
export function blocksOf(count: number, reach: (item: number, out: Float64Array) => void, width: number, depth: number): Blocks {
  const size = Math.max(SMALLEST, Math.sqrt((width * depth) / MOST_BLOCKS));
  const columns = Math.max(1, Math.ceil(width / size));
  const rows = Math.max(1, Math.ceil(depth / size));
  const at = new Float64Array(4);
  const cells = new Uint32Array(count);
  const sizes = new Uint32Array(columns * rows);
  const boxes = new Float32Array(columns * rows * BOUNDS_STRIDE);
  for (let c = 0; c < sizes.length; c++) boxes.set([Infinity, Infinity, -Infinity, -Infinity], c * BOUNDS_STRIDE);
  for (let i = 0; i < count; i++) {
    reach(i, at);
    const column = Math.min(columns - 1, Math.max(0, Math.floor((at[0] + width / 2) / size)));
    const row = Math.min(rows - 1, Math.max(0, Math.floor((at[1] + depth / 2) / size)));
    const c = row * columns + column;
    cells[i] = c;
    sizes[c]++;
    const o = c * BOUNDS_STRIDE;
    boxes[o] = Math.min(boxes[o], at[0] - at[2]);
    boxes[o + 1] = Math.min(boxes[o + 1], at[1] - at[3]);
    boxes[o + 2] = Math.max(boxes[o + 2], at[0] + at[2]);
    boxes[o + 3] = Math.max(boxes[o + 3], at[1] + at[3]);
  }
  const used = [...sizes.keys()].filter((c) => sizes[c] > 0);
  const starts = new Uint32Array(used.length + 1);
  const cursor = new Uint32Array(sizes.length);
  used.forEach((c, b) => {
    cursor[c] = starts[b];
    starts[b + 1] = starts[b] + sizes[c];
  });
  const order = new Uint32Array(count);
  for (let i = 0; i < count; i++) order[cursor[cells[i]]++] = i;
  const bounds = new Float32Array(used.length * BOUNDS_STRIDE);
  used.forEach((c, b) => bounds.set(boxes.subarray(c * BOUNDS_STRIDE, (c + 1) * BOUNDS_STRIDE), b * BOUNDS_STRIDE));
  return { order, starts, bounds };
}

/** Metres from an eye to the nearest point of a block whose buildings reach up to `top`. */
export function distanceTo({ bounds }: Blocks, block: number, eye: { x: number; y: number; z: number }, top: number): number {
  const o = block * BOUNDS_STRIDE;
  return Math.hypot(
    Math.max(bounds[o] - eye.x, 0, eye.x - bounds[o + 2]),
    Math.max(0, eye.y - top),
    Math.max(bounds[o + 1] - eye.z, 0, eye.z - bounds[o + 3]),
  );
}
