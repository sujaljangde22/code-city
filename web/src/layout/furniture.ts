/** Fixed details derived from the layout: where towers step back, and where street lamps stand. */
import { NONE, type City } from '../types';
import { FLOOR_HEIGHT, floorsOf } from './scale';
import type { CityLayout } from './treemap';

/** A ledge above anything that can be built: the building has no setback there. */
export const NO_LEDGE = 1e4;

function noise(file: number, salt: number): number {
  let h = Math.imul(file ^ (salt * 0x9e3779b1), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Two setback heights per file, from the tallest it ever was, so they never move while floors come and go.
 * `time` rows belong to files `firstFile ..`; files without rows keep a plain box.
 */
export function ledgesOf(time: City['time'], firstFile = 0): Float32Array {
  const rows = time.offsets.length - 1;
  const ledges = new Float32Array(rows * 2).fill(NO_LEDGE);
  for (let row = 0; row < rows; row++) {
    let loc = 0;
    for (let i = time.offsets[row]; i < time.offsets[row + 1]; i++) if (time.loc[i] !== NONE) loc = Math.max(loc, time.loc[i]);
    const floors = floorsOf(loc);
    const file = firstFile + row;
    const shape = noise(file, 1);
    if (floors < 9 || shape < 0.28) continue;
    const first = Math.round(floors * (floors > 20 ? 0.34 + 0.24 * noise(file, 2) : 0.6 + 0.2 * noise(file, 2)));
    ledges[row * 2] = first * FLOOR_HEIGHT;
    if (floors > 20 && shape > 0.45) ledges[row * 2 + 1] = Math.round(first + (floors - first) * (0.45 + 0.3 * noise(file, 3))) * FLOOR_HEIGHT;
  }
  return ledges;
}

/** x, z, brightness, reach in metres, and the direction (radians) the arm points in. */
export const LAMP_STRIDE = 5;
const MAX_LAMPS = 16_000;

/** Bright lamps along the streets between districts, small ones along the alleys between folders. */
export function placeLamps(layout: CityLayout): Float32Array {
  const lamps: number[] = [];
  const ring = (rects: Float32Array, i: number, spacing: number, offset: number, bright: number, reach: number): void => {
    const cx = rects[i * 4];
    const cz = rects[i * 4 + 1];
    const hw = rects[i * 4 + 2] + offset;
    const hd = rects[i * 4 + 3] + offset;
    if (hw < 2 || hd < 2) return;
    const nx = Math.max(1, Math.round((2 * hw) / spacing));
    const nz = Math.max(1, Math.round((2 * hd) / spacing));
    for (let n = 0; n < nx; n++) {
      const x = cx - hw + ((n + 0.5) * 2 * hw) / nx;
      lamps.push(x, cz - hd, bright, reach, -Math.PI / 2, x, cz + hd, bright, reach, Math.PI / 2);
    }
    for (let n = 0; n < nz; n++) {
      const z = cz - hd + ((n + 0.5) * 2 * hd) / nz;
      lamps.push(cx - hw, z, bright, reach, Math.PI, cx + hw, z, bright, reach, 0);
    }
  };
  let spacing = 1;
  const estimate = (): number => {
    let count = 0;
    for (let i = 0; i < layout.districts.length; i += 4) count += (4 * (layout.districts[i + 2] + layout.districts[i + 3])) / 27;
    for (let i = 0; i < layout.folders.length; i += 4) count += (4 * (layout.folders[i + 2] + layout.folders[i + 3])) / 24;
    return count;
  };
  spacing = Math.max(1, estimate() / MAX_LAMPS);
  for (let i = 0; i < layout.districts.length / 4; i++) ring(layout.districts, i, 27 * spacing, -0.7, 1, 28);
  for (let i = 0; i < layout.folders.length / 4; i++) ring(layout.folders, i, 24 * spacing, 1.4, 0.34, 11);
  const quay = coastline(layout.width, layout.depth);
  for (let i = 0; i < quay.length; i += 2) {
    const [x, z] = quay[i];
    const r = Math.hypot(x, z);
    lamps.push(x * (1 - 5 / r), z * (1 - 5 / r), 0.7, 22, Math.atan2(z, x));
  }
  return Float32Array.from(lamps);
}

const SHORE = 24;

/** The quay around the city: a rounded rectangle, gently irregular, about 30 m between points. */
export function coastline(width: number, depth: number): [number, number][] {
  const hw = width / 2 + SHORE;
  const hd = depth / 2 + SHORE;
  const steps = 2 * Math.round(Math.min(600, Math.max(48, (4 * (hw + hd)) / 30)));
  return Array.from({ length: steps }, (_, i) => {
    const a = (i / steps) * 2 * Math.PI;
    const c = Math.cos(a) * hw;
    const s = Math.sin(a) * hd;
    // A superellipse that contains the rectangle, pushed out by slow waves.
    const r = Math.pow(Math.pow(Math.abs(c / hw), 7) + Math.pow(Math.abs(s / hd), 7), -1 / 7);
    const wave = 1.045 + 0.022 * Math.sin(3 * a + 0.7) + 0.015 * Math.sin(5 * a + 2.1) + 0.008 * Math.sin(11 * a);
    return [c * r * wave, s * r * wave];
  });
}
