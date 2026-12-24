import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { OrbitController } from '../../src/render/camera/orbit';
import { Rig } from '../../src/render/camera/rig';
import { streetEntry, WalkController } from '../../src/render/camera/walk';
import { Flyover, planFlyover, sampleKeys } from '../../src/render/flyover';
import { world } from './world';

const scene = world(600);
const { layout, grid, height } = scene;
const { width, depth } = layout;
const walkWorld = { rects: layout.buildings, grid, width, depth, districts: layout.districts, stands: () => true };
const indoors = (x: number, z: number): boolean => {
  for (let i = 0; i < layout.buildings.length; i += 4) {
    const [cx, cz, hw, hd] = layout.buildings.subarray(i, i + 4);
    if (Math.abs(x - cx) < hw && Math.abs(z - cz) < hd) return true;
  }
  return false;
};

describe('WalkController', () => {
  it('never ends up inside a building, however it runs', () => {
    const walk = new WalkController();
    walk.setWorld(walkWorld);
    for (let run = 0; run < 24; run++) {
      const entry = streetEntry(layout.districts, (run / 24 - 0.5) * width, ((run * 7) % 24 / 24 - 0.5) * depth, run);
      walk.place(entry.x, entry.z, run * 0.7, 0);
      walk.input.forward = 1;
      walk.input.right = run % 3 - 1;
      walk.input.run = run % 2 === 0;
      for (let i = 0; i < 120; i++) {
        walk.update(run % 4 === 0 ? 0.1 : 1 / 60);
        expect(indoors(walk.position.x, walk.position.z)).toBe(false);
      }
    }
  });

  it('starts on a street at eye level', () => {
    const walk = new WalkController();
    walk.setWorld(walkWorld);
    const entry = streetEntry(layout.districts, 0, 0, 0.3);
    walk.place(entry.x, entry.z, entry.yaw, 0);
    expect(walk.position.x).toBeCloseTo(entry.x);
    expect(walk.position.z).toBeCloseTo(entry.z);
    expect(walk.position.y).toBeGreaterThan(1.6);
    expect(walk.position.y).toBeLessThan(2);
  });

  it('covers the same ground at any frame rate', () => {
    const distance = (fps: number): number => {
      const walk = new WalkController();
      walk.input.forward = 1;
      for (let i = 0; i < 2 * fps; i++) walk.update(1 / fps);
      return walk.position.length();
    };
    expect(distance(30)).toBeCloseTo(distance(144), 0);
  });
});

describe('OrbitController', () => {
  it('stays above ground, inside its limits and over the city', () => {
    const orbit = new OrbitController();
    orbit.setBounds({ width, depth, tallest: 80 });
    orbit.overview(1.6);
    for (let i = 0; i < 400; i++) {
      orbit.turn(Math.sin(i) * 0.4, Math.cos(i * 1.7) * 0.5);
      orbit.pan(Math.sin(i * 0.3) * 200, Math.cos(i * 0.21) * 200);
      orbit.zoom(1 + Math.sin(i * 0.9) * 0.5);
      orbit.update(1 / 60);
      expect(orbit.pose.position.y).toBeGreaterThanOrEqual(2);
      expect(Math.abs(orbit.target.x)).toBeLessThanOrEqual(width / 2 + 1e-6);
      expect(Math.abs(orbit.target.z)).toBeLessThanOrEqual(depth / 2 + 1e-6);
    }
  });
});

describe('Rig', () => {
  const make = () => {
    const events = { mode: vi.fn(), flyover: vi.fn() };
    const rig = new Rig(new PerspectiveCamera(), events, vi.fn());
    rig.setCity({ width, depth, tallest: 80 }, walkWorld, false, 1.6);
    return { rig, events };
  };

  it.each(['orbit', 'walk'] as const)('restores a shared %s view exactly', (mode) => {
    const { rig } = make();
    rig.setMode(mode);
    for (let i = 0; i < 200; i++) rig.update(1 / 60);
    const shared = rig.getState();
    const other = make().rig;
    other.setState(shared, false);
    other.update(0);
    expect(other.getState()).toEqual(shared);
  });

  it('moves between modes without a jump', () => {
    const { rig } = make();
    const at = (): Vector3 => new Vector3(...rig.getState().position);
    rig.update(1 / 60);
    let last = at();
    rig.setMode('walk');
    const total = last.length();
    for (let i = 0; i < 150; i++) {
      rig.update(1 / 60);
      const now = at();
      expect(now.distanceTo(last)).toBeLessThan(total * 0.06);
      last = now;
    }
    expect(last.y).toBeLessThan(2);
  });

  it('reports the start and the end of a flyover once', () => {
    const { rig, events } = make();
    rig.play(new Flyover(planFlyover({ layout, grid, height, burning: [] })));
    for (let i = 0; i < 4000; i++) rig.update(1 / 20);
    expect(events.flyover.mock.calls).toEqual([[true], [false]]);
  });
});

describe('planFlyover', () => {
  const eye = new Vector3();
  const target = new Vector3();

  it.each([[600, 1], [60, 2], [2500, 3], [3, 4]])('clears every roof and moves smoothly (%i files)', (files, seed) => {
    const city = world(files, seed);
    const keys = planFlyover({ ...city, burning: [] });
    const duration = keys.at(-1)!.time;
    expect(duration).toBeGreaterThan(15);
    expect(duration).toBeLessThan(120);
    const before = new Vector3();
    const near = new Uint32Array(128);
    const dt = 1 / 30;
    let step = 0;
    for (let t = 0; t <= duration; t += dt) {
      sampleKeys(keys, t, eye, target);
      expect(eye.y).toBeGreaterThan(2);
      const count = city.grid.near(eye.x, eye.z, 0.5, near);
      for (let n = 0; n < count; n++) expect(eye.y).toBeGreaterThan(city.height(near[n]));
      if (t > 0) {
        const now = eye.distanceTo(before);
        // The change of speed between two frames, relative to the speed itself, stays small.
        if (t > dt) expect(Math.abs(now - step)).toBeLessThan(0.12 * Math.max(now, step) + 0.25);
        step = now;
      }
      before.copy(eye);
    }
  });

  it('circles a burning tower when there is one', () => {
    const file = 77;
    const tall = (f: number): number => (f === file ? 60 : height(f));
    const keys = planFlyover({ layout, grid, height: tall, burning: [file] });
    const looksAt = keys.filter((key) => Math.hypot(key.target.x - layout.buildings[file * 4], key.target.z - layout.buildings[file * 4 + 1]) < 1);
    expect(looksAt.length).toBeGreaterThanOrEqual(8);
  });
});
