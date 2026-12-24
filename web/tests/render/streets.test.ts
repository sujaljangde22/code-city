import { describe, expect, it } from 'vitest';
import { RIBBON_STRIDE, roundCorners, StreetMap, type Partners } from '../../src/layout/streets';
import { world } from './world';

const { layout } = world(500);
const map = new StreetMap(layout);
const partners = (files: number[], word = 1): Partners => ({ files: Uint32Array.from(files), masks: Uint32Array.from(files.flatMap(() => [word, 0, 0, 0])) });
const none = partners([]);
const inside = (x: number, z: number, file: number, shrink: number): boolean => {
  const [cx, cz, hw, hd] = layout.buildings.subarray(file * 4, file * 4 + 4);
  return Math.abs(x - cx) < hw - shrink && Math.abs(z - cz) < hd - shrink;
};
const gap = (x: number, z: number, file: number): number => {
  const [cx, cz, hw, hd] = layout.buildings.subarray(file * 4, file * 4 + 4);
  return Math.hypot(Math.max(0, Math.abs(x - cx) - hw), Math.max(0, Math.abs(z - cz) - hd));
};

describe('StreetMap', () => {
  const targets = [3, 120, 260, 499];
  const route = map.route({ file: 40, outgoing: partners(targets), incoming: none });
  const points = Array.from({ length: route.ribbon.length / RIBBON_STRIDE }, (_, v) => route.ribbon.subarray(v * RIBBON_STRIDE, (v + 1) * RIBBON_STRIDE));

  it('starts at the selected building and reaches every partner', () => {
    for (const file of [40, ...targets]) expect(Math.min(...points.map((p) => gap(p[0], p[1], file)))).toBeLessThan(2.5 * map.cell);
  });

  it('goes around buildings', () => {
    // Roads may brush a wall by a cell, but never cross a building.
    for (const p of points) for (let file = 0; file < 500; file++) expect(inside(p[0], p[1], file, 2 * map.cell)).toBe(false);
  });

  it('counts metres away from the selected file, with unit normals and valid triangles', () => {
    expect(Math.min(...points.map((p) => p[4]))).toBeCloseTo(0);
    for (const p of points) {
      expect(p[4]).toBeGreaterThan(-1e-3);
      expect(Math.hypot(p[2], p[3])).toBeCloseTo(1);
    }
    for (const v of route.index) expect(v).toBeLessThan(points.length);
  });

  it('joins what two partners share, and remembers when each import exists', () => {
    const together = map.route({ file: 40, outgoing: { files: Uint32Array.of(3, 120), masks: Uint32Array.of(1, 0, 0, 0, 2, 0, 0, 0) }, incoming: none });
    const seen = new Set<number>();
    for (let v = 0; v < together.masks.length; v += 4) seen.add(together.masks[v]);
    for (const mask of seen) expect([1, 2, 3]).toContain(mask);
    expect(seen.has(1) || seen.has(3)).toBe(true);
    expect(seen.has(2) || seen.has(3)).toBe(true);
  });

  it('draws nothing for no partners or only the file itself', () => {
    expect(map.route({ file: 7, outgoing: none, incoming: none }).index).toHaveLength(0);
    expect(map.route({ file: 7, outgoing: partners([7]), incoming: none }).index).toHaveLength(0);
  });

  it('is deterministic', () => {
    expect(map.route({ file: 40, outgoing: partners(targets), incoming: none })).toEqual(route);
  });
});

describe('roundCorners', () => {
  it('keeps the ends and stays within the corner', () => {
    const line = roundCorners([[0, 0], [20, 0], [20, 20]], 6);
    expect(line[0]).toEqual([0, 0]);
    expect(line.at(-1)).toEqual([20, 20]);
    expect(line).not.toContainEqual([20, 0]);
    for (const [x, z] of line) expect(x >= 0 && x <= 20 && z >= 0 && z <= 20).toBe(true);
  });
});
