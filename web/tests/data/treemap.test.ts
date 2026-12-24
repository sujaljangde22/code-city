import { describe, expect, it } from 'vitest';
import { syntheticCity } from '../../bench/synthetic';
import { footprintArea } from '../../src/layout/scale';
import { layoutCity } from '../../src/layout/treemap';
import { NONE, type City } from '../../src/types';

interface Box { x0: number; z0: number; x1: number; z1: number }
const EPS = 2e-3; // rectangles are stored as f32 in a city kilometres wide
const box = (rects: Float32Array, i: number): Box => {
  const [x, z, w, d] = rects.subarray(i * 4, i * 4 + 4);
  return { x0: x - w, z0: z - d, x1: x + w, z1: z + d };
};
const inside = (a: Box, b: Box): boolean => a.x0 >= b.x0 - EPS && a.z0 >= b.z0 - EPS && a.x1 <= b.x1 + EPS && a.z1 <= b.z1 + EPS;

/** Pairs closer than `gap`, by a sweep along x. */
function overlaps(rects: Float32Array, gap = 0): string[] {
  const boxes = Array.from({ length: rects.length / 4 }, (_, i) => ({ i, ...box(rects, i) })).sort((a, b) => a.x0 - b.x0);
  const found: string[] = [];
  boxes.forEach((a, n) => {
    for (let m = n + 1; m < boxes.length && boxes[m].x0 < a.x1 + gap - EPS; m++) {
      const b = boxes[m];
      if (b.z0 < a.z1 + gap - EPS && a.z0 < b.z1 + gap - EPS) found.push(`${a.i}/${b.i}`);
    }
  });
  return found;
}

const sizes = [1, 2, 7, 60, 400, 3000, 20_000];
describe.each(sizes.map((files) => ({ files, seed: files * 7 + 1 })))('a city of $files files', ({ files, seed }) => {
  const city = syntheticCity({ files, seed, snapshots: 4 });
  const layout = layoutCity(city);
  const K = city.districts.dir.length;

  it('never overlaps', () => {
    expect(overlaps(layout.lots)).toEqual([]);
    expect(overlaps(layout.buildings, 0.5)).toEqual([]);
    expect(overlaps(layout.districts, 10)).toEqual([]);
  });

  it('keeps buildings in lots, lots in districts, districts in the city', () => {
    const whole = { x0: -layout.width / 2, z0: -layout.depth / 2, x1: layout.width / 2, z1: layout.depth / 2 };
    for (let k = 0; k < K; k++) expect(inside(box(layout.districts, k), whole)).toBe(true);
    for (let i = 0; i < files; i++) {
      const lot = box(layout.lots, i);
      if (!inside(lot, box(layout.districts, city.files.district[i]))) throw new Error(`lot ${i} leaves its district`);
      if (!inside(box(layout.buildings, i), lot)) throw new Error(`building ${i} leaves its lot`);
    }
  });

  it('gives every file real ground, close to what its size asks for', () => {
    let exact = 0;
    for (let i = 0; i < files; i++) {
      const [, , w, d] = layout.buildings.subarray(i * 4, i * 4 + 4);
      expect(Math.min(w, d)).toBeGreaterThan(0.5);
      const wanted = footprintArea(city.files.maxBytes[i]);
      expect(4 * w * d).toBeLessThan(wanted * 1.001);
      if (4 * w * d > wanted * 0.8) exact++;
    }
    expect(exact / files).toBeGreaterThan(0.9);
  });

  it('is deterministic and independent of time', () => {
    expect(layoutCity(city)).toEqual(layout);
    const { time, heat } = syntheticCity({ files, seed: seed + 1, snapshots: 9 });
    expect(layoutCity({ ...city, time, heat } as City)).toEqual(layout);
  });
});

describe('awkward trees', () => {
  const tree = (parent: number[], districts: [number, number, number][], dir: number[]): Parameters<typeof layoutCity>[0] => ({
    fileCount: dir.length,
    dirs: { parent: Uint32Array.from(parent), name: new Uint32Array(parent.length) },
    districts: {
      dir: Uint32Array.from(districts, (d) => d[0]),
      firstFile: Uint32Array.from(districts, (d) => d[1]),
      fileCount: Uint32Array.from(districts, (d) => d[2]),
    },
    files: {
      name: new Uint32Array(dir.length), dir: Uint32Array.from(dir), maxBytes: new Uint32Array(dir.length).fill(5000),
      district: Uint16Array.from(dir, (_, i) => districts.findIndex(([, first, n]) => i >= first && i < first + n)),
      lang: new Uint8Array(dir.length), flags: new Uint8Array(dir.length),
    },
  });

  it('handles an empty repository and an empty district', () => {
    expect(layoutCity(tree([NONE], [], [])).width).toBe(0);
    expect(layoutCity(tree([NONE, 0], [[0, 0, 0], [1, 0, 2]], [1, 1])).width).toBeGreaterThan(0);
  });

  it('separates a district from another one nested in its directory', () => {
    // src/ (files of its own) and src/deep/ are both districts.
    const layout = layoutCity(tree([NONE, 0, 1], [[1, 0, 3], [2, 3, 3]], [1, 1, 1, 2, 2, 2]));
    expect(overlaps(layout.districts, 10)).toEqual([]);
  });

  it('spends no ground on chains of single folders', () => {
    const chain = layoutCity(tree([NONE, 0, 1, 2, 3, 4], [[1, 0, 2]], [5, 5]));
    const flat = layoutCity(tree([NONE, 0], [[1, 0, 2]], [1, 1]));
    expect(chain.buildings).toEqual(flat.buildings);
    expect(chain.folders).toHaveLength(0);
  });

  it('survives a file outside its district directory', () => {
    expect(layoutCity(tree([NONE, 0, 0], [[1, 0, 2]], [1, 2])).buildings[6]).toBeGreaterThan(0);
  });
});
