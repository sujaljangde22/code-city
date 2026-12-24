/** Trees and traffic. They make the streets look inhabited and measure nothing. */
import { coastline } from './furniture';
import type { CityLayout } from './treemap';

/** x, z, radius of the crown in metres, and a chance that makes no two alike. */
export const TREE_STRIDE = 4;
export const MAX_TREES = 6000;
/** At most this share of them grows on the shore, so that some are left for the streets. */
const ON_SHORE = 0.6;
/** Metres from the coastline: trees stand on grass, neither on the quay ... */
const QUAY = 7;
/** ... nor on the streets around the city. */
const STREET = 2;

/** Centre and half sizes of the loop a car drives, how far along it starts, metres per second, and a chance. */
export const CAR_STRIDE = 7;
export const MAX_CARS = 2600;
/** Metres from a district to the middle of the lane around it; the street is 16 m wide. */
const LANE = 4.5;
const CAR_EVERY = 34; // metres

/** mulberry32: the same trees on every machine. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Groves along the shore, and rows along the pavements of most districts. */
export function placeTrees({ width, depth, districts }: CityLayout): Float32Array {
  const random = seeded(11);
  const trees: number[] = [];
  const count = (): number => trees.length / TREE_STRIDE;

  const shore = coastline(width, depth);
  /** Whether a point near corner `i` of the coastline is on the grass behind it. */
  const onGrass = (x: number, z: number, i: number): boolean => {
    if (Math.abs(x) < width / 2 + STREET && Math.abs(z) < depth / 2 + STREET) return false;
    if (Math.hypot(x, z) > Math.hypot(...shore[i])) return false;
    for (let k = -3; k <= 3; k++) {
      const [px, pz] = shore[(i + k + shore.length) % shore.length];
      if (Math.hypot(px - x, pz - z) < QUAY) return false;
    }
    return true;
  };
  for (let grove = 0; grove < shore.length * 3 && count() < MAX_TREES * ON_SHORE; grove++) {
    const corner = Math.floor(random() * shore.length);
    const [cx, cz] = shore[corner];
    const inland = 1 - 13 / Math.hypot(cx, cz);
    const size = 2 + Math.floor(random() * 9);
    for (let n = 0; n < size; n++) {
      const x = cx * inland + (random() - 0.5) * 22;
      const z = cz * inland + (random() - 0.5) * 22;
      if (onGrass(x, z, corner)) trees.push(x, z, 1.5 + 2 * random() * random() + 0.5 * random(), random());
    }
  }

  const row = (from: number, to: number, plant: (along: number) => [x: number, z: number]): void => {
    for (let along = from + 6; along < to - 4; along += 11) {
      if (random() < 0.8) trees.push(...plant(along + random() * 2), 1.5 + 0.9 * random(), random());
    }
  };
  for (let k = 0; k < districts.length; k += 4) {
    const [cx, cz, hw, hd] = districts.subarray(k, k + 4);
    if (hw < 6 || hd < 6 || random() > 0.7) continue;
    for (const side of [-1, 1]) {
      row(cx - hw, cx + hw, (x) => [x, cz + side * (hd + 0.9)]);
      row(cz - hd, cz + hd, (z) => [cx + side * (hw + 0.9), z]);
    }
  }
  return Float32Array.from(trees.slice(0, MAX_TREES * TREE_STRIDE));
}

/** Every district has its own lane around it, and its cars keep to that. Large cities have fewer cars per metre. */
export function placeCars({ districts }: CityLayout): Float32Array {
  const random = seeded(23);
  const cars: number[] = [];
  const lanes: [cx: number, cz: number, hw: number, hd: number][] = [];
  for (let k = 0; k < districts.length; k += 4) {
    const [cx, cz, hw, hd] = districts.subarray(k, k + 4);
    if (hw >= 8 && hd >= 8) lanes.push([cx, cz, hw + LANE, hd + LANE]);
  }
  const lengthOf = ([, , hw, hd]: (typeof lanes)[number]): number => 4 * (hw + hd);
  const every = Math.max(CAR_EVERY, lanes.reduce((sum, lane) => sum + lengthOf(lane), 0) / MAX_CARS);
  for (const lane of lanes) {
    const length = lengthOf(lane);
    for (let n = 0; n < Math.floor(length / every); n++) cars.push(...lane, random() * length, 8 + 6 * random(), random());
  }
  return Float32Array.from(cars);
}
