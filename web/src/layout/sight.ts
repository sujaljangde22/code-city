import type { SpatialGrid } from './spatial';

export interface Point { x: number; y: number; z: number }

const STEP = 12; // metres between two looks along the line
const scratch = new Uint32Array(256);

/**
 * Buildings that stand between an eye and a point, within `reach` metres of the line and taller than it is there.
 * Walks from the point to the eye and stops where the line has risen above the whole city.
 */
export function blockers(
  grid: SpatialGrid, height: (file: number) => number, tallest: number, eye: Point, point: Point, start: number, reach: number,
): Set<number> {
  const found = new Set<number>();
  const length = Math.hypot(eye.x - point.x, eye.z - point.z);
  for (let along = start; along < length; along += STEP) {
    const t = along / length;
    const line = point.y + (eye.y - point.y) * t;
    if (line > tallest) break;
    const n = grid.near(point.x + (eye.x - point.x) * t, point.z + (eye.z - point.z) * t, reach + STEP / 2, scratch);
    for (let i = 0; i < n; i++) if (!found.has(scratch[i]) && height(scratch[i]) > line) found.add(scratch[i]);
  }
  return found;
}
