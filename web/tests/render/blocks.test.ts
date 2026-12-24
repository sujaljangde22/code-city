import { describe, expect, it } from 'vitest';
import { blocksOf, BOUNDS_STRIDE, distanceTo } from '../../src/layout/blocks';
import { blockers } from '../../src/layout/sight';
import { quadsOf } from '../../src/render/instances';
import { world } from './world';

const { layout, grid, height } = world(900);
const files = layout.buildings.length / 4;
const rect = (file: number): number[] => [...layout.buildings.subarray(file * 4, file * 4 + 4)];

describe('blocksOf', () => {
  const { order, starts, bounds } = blocksOf(files, (file, out) => out.set(rect(file)), layout.width, layout.depth);

  it('holds every item once, in few blocks', () => {
    expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: files }, (_, i) => i));
    expect(starts.length - 1).toBeLessThanOrEqual(81);
    expect(starts.at(-1)).toBe(files);
  });

  it('bounds what is in a block, so that culling never loses a building', () => {
    for (let b = 0; b + 1 < starts.length; b++) {
      const [x0, z0, x1, z1] = bounds.subarray(b * BOUNDS_STRIDE, (b + 1) * BOUNDS_STRIDE);
      for (const file of order.subarray(starts[b], starts[b + 1])) {
        const [x, z, hw, hd] = rect(file);
        expect(Math.min(x - hw - x0, z - hd - z0, x1 - x - hw, z1 - z - hd)).toBeGreaterThan(-1e-3);
      }
    }
  });

  it('tells how far a block is from an eye', () => {
    const [x0, z0, x1, z1] = bounds;
    const blocks = { order, starts, bounds };
    const top = 60;
    expect(distanceTo(blocks, 0, { x: (x0 + x1) / 2, y: 2, z: (z0 + z1) / 2 }, top)).toBe(0);
    expect(distanceTo(blocks, 0, { x: x1 + 30, y: 2, z: z1 + 40 }, top)).toBeCloseTo(50, 3);
    expect(distanceTo(blocks, 0, { x: x0, y: top + 25, z: z0 }, top)).toBeCloseTo(25, 3);
  });

  it('copes with a city of nothing', () => {
    expect(blocksOf(0, () => undefined, 100, 100).starts).toEqual(Uint32Array.of(0));
  });
});

describe('blockers', () => {
  const tallest = 68;
  const target = 100;
  const [x, z] = rect(target);
  const seenFrom = (eye: { x: number; y: number; z: number }): Set<number> => blockers(grid, height, tallest, eye, { x, y: 5, z }, 0, 1);

  it('finds what a dense scan of the line finds', () => {
    for (let k = 0; k < 12; k++) {
      const eye = { x: x + Math.cos(k) * 300, y: 60, z: z + Math.sin(k) * 300 };
      const found = seenFrom(eye);
      for (let t = 0; t < 1; t += 0.002) {
        const at = { x: x + (eye.x - x) * t, y: 5 + (eye.y - 5) * t, z: z + (eye.z - z) * t };
        for (let file = 0; file < files; file++) {
          const [cx, cz, hw, hd] = rect(file);
          // A margin in height, because the line is only looked at every few metres.
          if (Math.abs(at.x - cx) < hw && Math.abs(at.z - cz) < hd && height(file) > at.y + 3) expect(found).toContain(file);
        }
      }
    }
  });

  it('finds nothing in front of a sign that hangs above every roof', () => {
    expect(blockers(grid, height, tallest, { x: x + 400, y: 90, z }, { x, y: tallest, z }, 0, 1).size).toBe(0);
  });
});

describe('quadsOf', () => {
  it('repeats an instance for each of its corners', () => {
    const corners = Float32Array.of(-1, 0, 1, 1, 0, 1, 1, 0, -1, -1, 0, -1);
    const quads = quadsOf(corners, Float32Array.of(10, 20, 7, 30, 40, 8), 3, [['aAt', 0, 2], ['aKind', 2, 1]]);
    const [position, at, kind] = ['position', 'aAt', 'aKind'].map((name) => quads.getAttribute(name));
    expect(position.count).toBe(8);
    expect([position.getX(5), position.getZ(5)]).toEqual([1, 1]);
    expect([at.getX(3), at.getY(3), kind.getX(3)]).toEqual([10, 20, 7]);
    expect([at.getX(4), at.getY(4), kind.getX(4)]).toEqual([30, 40, 8]);
    expect([...quads.getIndex()!.array].slice(6)).toEqual([4, 5, 6, 4, 6, 7]);
  });
});
