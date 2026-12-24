import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { Backdrop } from '../../src/render/backdrop';
import { OrbitController } from '../../src/render/camera/orbit';
import { Pose } from '../../src/render/camera/pose';
import { Rig } from '../../src/render/camera/rig';
import { streetEntry, WalkController } from '../../src/render/camera/walk';
import { Flyover, planFlyover, sampleKeys } from '../../src/render/flyover';
import { world } from './world';

const scene = world(600);
const { layout, grid, height } = scene;
const { width, depth } = layout;
const walkWorld = { rects: layout.buildings, grid, width, depth, districts: layout.districts, stands: () => true };
const skyline = Float32Array.from([...layout.buildings.keys()].filter((i) => i % 4 === 0).flatMap((i) => [layout.buildings[i], height(i / 4), layout.buildings[i + 1]]));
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
      const entry = streetEntry(walkWorld, (run / 24 - 0.5) * width, ((run * 7) % 24 / 24 - 0.5) * depth, run);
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
    const entry = streetEntry(walkWorld, 0, 0, 0.3);
    walk.place(entry.x, entry.z, entry.yaw, 0);
    expect(walk.position.x).toBeCloseTo(entry.x);
    expect(walk.position.z).toBeCloseTo(entry.z);
    expect(walk.position.y).toBeGreaterThan(1.6);
    expect(walk.position.y).toBeLessThan(2);
  });

  it('prefers a street with buildings to a nearer one where nothing stands', () => {
    const near = (x: number, z: number): number => [...layout.buildings.keys()].filter((i) => i % 4 === 0 && Math.hypot(layout.buildings[i] - x, layout.buildings[i + 1] - z) < 100).length;
    const east = { ...walkWorld, stands: (file: number) => layout.buildings[file * 4] > width * 0.15 };
    const from = streetEntry(walkWorld, -width * 0.1, 0, 0);
    const lively = streetEntry(east, -width * 0.1, 0, 0);
    expect(near(from.x, from.z)).toBeGreaterThan(0);
    expect(lively.x).toBeGreaterThan(from.x);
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
  it.each([[1.78, 1], [2.4, 1], [0.46, 1.25]])('shows the whole skyline at aspect %f', (aspect, sideways) => {
    const tower = Float32Array.of(-width * 0.45, 420, depth * 0.4);
    const orbit = new OrbitController();
    orbit.setBounds({ width, depth, tallest: 420, skyline: Float32Array.of(...skyline, ...tower) });
    orbit.overview(aspect);
    const camera = new PerspectiveCamera(orbit.pose.fov, aspect, 1, 1e5);
    camera.position.copy(orbit.pose.position);
    camera.quaternion.copy(orbit.pose.rotation);
    camera.updateMatrixWorld();
    const seen = [...skyline.keys()].filter((i) => i % 3 === 0).map((i) => new Vector3().fromArray(skyline, i)).concat(new Vector3().fromArray(tower));
    let widest = 0;
    for (const at of seen) {
      at.project(camera);
      expect(Math.abs(at.y)).toBeLessThan(1);
      expect(Math.abs(at.x)).toBeLessThan(sideways);
      widest = Math.max(widest, Math.abs(at.x) / sideways, Math.abs(at.y));
    }
    expect(widest).toBeGreaterThan(0.75); // and no further away than it needs to be
  });

  it('stays above ground, inside its limits and over the city', () => {
    const orbit = new OrbitController();
    orbit.setBounds({ width, depth, tallest: 80, skyline });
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
    const camera = new PerspectiveCamera();
    const rig = new Rig(camera, events, vi.fn());
    rig.setCity({ width, depth, tallest: 80, skyline }, walkWorld, false, 1.6);
    return { rig, events, camera };
  };

  it.each([false, true])('never tells of a walk in the air, not even on the way down (reduced motion: %s)', (reduced) => {
    const { rig } = make();
    rig.reducedMotion = reduced;
    const above = rig.getState();
    rig.setMode('walk');
    const street = rig.getState();
    expect(street.mode).toBe('walk');
    expect(street.position[1]).toBeLessThan(3);
    rig.update(1 / 60);
    expect(rig.getState().position[1]).toBeLessThan(3);
    rig.setMode('orbit');
    expect(rig.getState().mode).toBe('orbit');
    expect(rig.getState().position[1]).toBeGreaterThan(20);
    expect(above.position[1]).toBeGreaterThan(20);
  });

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
    const { rig, camera } = make();
    const at = (): Vector3 => camera.position.clone();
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

  it('takes longer, not faster, when it has to climb over towers', () => {
    const city = world(600, 1);
    const high = (file: number): number => city.height(file) * 5;
    const keys = planFlyover({ ...city, height: high, burning: [] });
    const reach = Math.max(180, Math.hypot(city.layout.width, city.layout.depth) / 2);
    const fastest = Math.max(62, reach * 0.21);
    for (let i = 1; i < keys.length; i++) {
      expect(keys[i].eye.distanceTo(keys[i - 1].eye) / (keys[i].time - keys[i - 1].time)).toBeLessThan(fastest * 1.001);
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

describe('beside the panels', () => {
  const lookAt = (share: number): { camera: PerspectiveCamera; target: Vector3 } => {
    const camera = new PerspectiveCamera(45, 1.6, 1, 1e5);
    const rig = new Rig(camera, { mode: vi.fn(), flyover: vi.fn() }, vi.fn());
    rig.setAside(share);
    rig.setState({ mode: 'orbit', position: [300, 260, 420], target: [40, 20, -60] }, false);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return { camera, target: new Vector3(40, 20, -60) };
  };

  it('shows what is orbited in the middle of what no panel covers, without moving the camera', () => {
    const centred = lookAt(0);
    const aside = lookAt(-0.28);
    expect(centred.target.clone().project(centred.camera).x).toBeCloseTo(0, 5);
    expect(aside.target.clone().project(aside.camera).x).toBeCloseTo(-0.28, 5);
    expect(aside.camera.position.distanceTo(centred.camera.position)).toBeLessThan(1e-6);
    expect(aside.camera.quaternion.angleTo(centred.camera.quaternion)).toBeLessThan(1e-6);
  });

  it('keeps an upright tower over the target upright', () => {
    const { camera, target } = lookAt(-0.28);
    const roof = target.clone().setY(150).project(camera);
    expect(roof.x).toBeCloseTo(target.project(camera).x, 5);
  });
});

describe('Backdrop', () => {
  it.each([1.33, 1.6, 2.4])('leaves the upper part of the picture free for the headline at aspect %f', (aspect) => {
    const tallest = Math.max(...skyline.filter((_, i) => i % 3 === 1));
    const camera = new PerspectiveCamera(45, aspect, 1, 1e5);
    const pose = new Pose();
    const backdrop = new Backdrop({ skyline, tallest }, () => aspect, true);
    let highest = -1;
    for (let t = 0; t < 120; t += 10) {
      expect(backdrop.sample(t, pose)).toBe(true);
      pose.apply(camera);
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      for (let i = 0; i < skyline.length; i += 3) {
        const at = new Vector3().fromArray(skyline, i).project(camera);
        if (at.z < 1) highest = Math.max(highest, at.y);
      }
    }
    expect(highest).toBeLessThan(0.3);
    expect(highest).toBeGreaterThan(0.1);
  });
});
