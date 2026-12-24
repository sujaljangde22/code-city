import { describe, expect, it } from 'vitest';
import { CAR_STRIDE, MAX_CARS, MAX_TREES, placeCars, placeTrees, TREE_STRIDE } from '../../src/layout/life';
import treeVertex from '../../src/render/shaders/tree.vert.glsl?raw';
import { ball, trunkShape } from '../../src/render/shapes';
import { world } from './world';

const { layout, grid } = world(900);
const { width, depth, districts } = layout;
/** The rows of a table with `stride` columns. */
const rows = (table: Float32Array, stride: number): number[][] =>
  Array.from({ length: table.length / stride }, (_, i) => [...table.subarray(i * stride, (i + 1) * stride)]);
/** How far a point is outside of a rectangle; negative inside. */
const outside = (x: number, z: number, [cx, cz, hw, hd]: number[]): number => Math.max(Math.abs(x - cx) - hw, Math.abs(z - cz) - hd);

describe('placeTrees', () => {
  const trees = rows(placeTrees(layout), TREE_STRIDE);

  it('plants the same trees every time, some on the shore and some in the streets', () => {
    expect(placeTrees(layout)).toEqual(placeTrees(layout));
    const shore = trees.filter(([x, z]) => outside(x, z, [0, 0, width / 2, depth / 2]) > 2);
    expect(shore.length).toBeGreaterThan(50);
    expect(trees.length - shore.length).toBeGreaterThan(50);
  });

  it('leaves the buildings and the lanes free', () => {
    const near = new Uint32Array(64);
    for (const [x, z] of trees) {
      expect(grid.near(x, z, 0.3, near)).toBe(0);
      // On the pavement right beside a district, or not in a street at all.
      const away = Math.min(...rows(districts, 4).map((district) => Math.abs(outside(x, z, district))));
      expect(away < 1.5 || outside(x, z, [0, 0, width / 2, depth / 2]) > 0).toBe(true);
    }
  });

  it('has a limit, however large the city', () => {
    const large = world(20_000).layout;
    expect(placeTrees(large).length / TREE_STRIDE).toBeLessThanOrEqual(MAX_TREES);
    expect(placeCars(large).length / CAR_STRIDE).toBeLessThanOrEqual(MAX_CARS);
  });

  it('copes with a city of one file', () => {
    const { layout: tiny } = world(1);
    for (const value of [...placeTrees(tiny), ...placeCars(tiny)]) expect(Number.isFinite(value)).toBe(true);
  });
});

describe('placeCars', () => {
  it('keeps every car on the street around one district', () => {
    const cars = rows(placeCars(layout), CAR_STRIDE);
    expect(cars.length).toBeGreaterThan(20);
    for (const [cx, cz, hw, hd, start, speed, chance] of cars) {
      const own = rows(districts, 4).find((d) => d[0] === cx && d[1] === cz && Math.abs(d[2] - hw) < 6 && Math.abs(d[3] - hd) < 6);
      expect(own).toBeDefined();
      // A car is 1.85 m wide and must neither touch the pavement nor the lane of the next district.
      expect(hw - own![2]).toBeGreaterThan(1);
      expect(hw - own![2]).toBeLessThan(8 - 1);
      expect(start).toBeLessThan(4 * (hw + hd));
      expect(speed).toBeGreaterThan(5);
      expect(chance).toBeLessThan(1);
    }
  });
});

describe('trunkShape', () => {
  it('is a closed ring that faces outwards, below every crown', () => {
    const { points, triangles } = trunkShape(5);
    const edges = new Map<string, number>();
    for (let i = 0; i < triangles.length; i += 3) {
      const [a, b, c] = triangles.slice(i, i + 3).map((corner) => points[corner]);
      const [u, v] = [b, c].map((point) => point.map((value, axis) => value - a[axis]));
      const facing = (u[1] * v[2] - u[2] * v[1]) * a[0] + (u[0] * v[1] - u[1] * v[0]) * a[2];
      expect(facing).toBeGreaterThan(0);
      for (let k = 0; k < 3; k++) {
        const edge = [triangles[i + k], triangles[i + ((k + 1) % 3)]].sort((x, y) => x - y).join();
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
    }
    // Only the rims at its foot and its top are open.
    expect([...edges.values()].filter((count) => count === 1)).toHaveLength(2 * 5);
    // tree.vert.glsl tells trunk and crown apart by height.
    expect(points.every(([, y]) => y === -3 || y === -2)).toBe(true);
    expect(ball(3).points.every(([, y]) => y > -1.5)).toBe(true);
    expect(treeVertex).toContain('position.y < -1.5');
    expect(treeVertex).toContain('position.y < -2.5');
  });
});
