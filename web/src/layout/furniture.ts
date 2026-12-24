/** Fixed details derived from the layout: where street lamps stand, and where the land ends. */
import type { CityLayout } from './treemap';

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
