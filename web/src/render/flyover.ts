import { Vector3 } from 'three';
import type { SpatialGrid } from '../layout/spatial';
import type { CityLayout } from '../layout/treemap';
import type { Pose } from './camera/pose';
import type { Shot } from './camera/rig';

/** A camera position and the point it looks at, at a moment. */
export interface Key { time: number; eye: Vector3; target: Vector3; fov: number }

export interface FlyoverScene {
  layout: CityLayout;
  grid: SpatialGrid;
  height(file: number): number;
  /** Files that burn right now, fiercest first. */
  burning: readonly number[];
}

const STREET = 8; // metres from a district's kerb to the middle of the street
const CLEARANCE = 9;
const FOV = 46;

interface Street { from: Vector3; to: Vector3; score: number }

/** The street with the most to see: long, central and lined with tall buildings. */
export function mainStreet({ layout, grid, height }: FlyoverScene): Street | null {
  const { districts, width, depth } = layout;
  const scratch = new Uint32Array(128);
  let best: Street | null = null;
  for (let k = 0; k < districts.length; k += 4) {
    const [cx, cz, hw, hd] = districts.subarray(k, k + 4);
    if (hw <= 0) continue;
    const edges: [number, number, number, number][] = [
      [cx - hw, cz + hd + STREET, cx + hw, cz + hd + STREET],
      [cx - hw, cz - hd - STREET, cx + hw, cz - hd - STREET],
      [cx + hw + STREET, cz - hd, cx + hw + STREET, cz + hd],
      [cx - hw - STREET, cz - hd, cx - hw - STREET, cz + hd],
    ];
    for (const [x0, z0, x1, z1] of edges) {
      const length = Math.hypot(x1 - x0, z1 - z0);
      let skyline = 0;
      const steps = Math.max(2, Math.ceil(length / 30));
      for (let i = 0; i <= steps; i++) {
        const x = x0 + ((x1 - x0) * i) / steps;
        const z = z0 + ((z1 - z0) * i) / steps;
        const count = grid.near(x, z, 24, scratch);
        let tallest = 0;
        for (let n = 0; n < count; n++) tallest = Math.max(tallest, height(scratch[n]));
        skyline += Math.min(tallest, 90);
      }
      const middle = 1 - Math.hypot((x0 + x1) / width, (z0 + z1) / depth) * 0.45;
      const score = Math.sqrt(Math.min(length, 420)) * (8 + skyline / (steps + 1)) * middle;
      if (!best || score > best.score) best = { from: new Vector3(x0, 0, z0), to: new Vector3(x1, 0, z1), score };
    }
  }
  return best;
}

/** Skyline from the water, down the main street, once around the hero tower, and out to the whole city. */
export function planFlyover(scene: FlyoverScene): Key[] {
  const { layout, height } = scene;
  const { buildings, width, depth } = layout;
  const reach = Math.max(180, Math.hypot(width, depth) / 2);
  const keys: Key[] = [];
  const speeds: number[] = [];
  const at = (eye: Vector3, target: Vector3, speed: number, fov = FOV): void => {
    keys.push({ time: 0, eye: eye.clone(), target: target.clone(), fov });
    speeds.push(speed);
  };

  let hero = 0;
  let tallest = 0;
  for (let i = 0; i < buildings.length / 4; i++) {
    const h = height(i);
    if (h > tallest) {
      tallest = h;
      hero = i;
    }
  }
  // A fire is a better story than height, if it can be seen above its neighbours.
  const fire = scene.burning.find((file) => height(file) > tallest * 0.3);
  if (fire !== undefined) hero = fire;
  const tower = new Vector3(buildings[hero * 4], 0, buildings[hero * 4 + 1]);
  const top = height(hero);

  const street = mainStreet(scene);
  if (street) {
    // Fly towards the glow on the horizon, see skyRadiance() in atmosphere.glsl.
    let { from, to } = street;
    if (to.z - to.x * 0.38 > from.z - from.x * 0.38) [from, to] = [to, from];
    const along = to.clone().sub(from).normalize();
    const length = from.distanceTo(to);
    const entry = (distance: number, y: number): Vector3 => from.clone().addScaledVector(along, -distance).setY(y);
    const ahead = (distance: number, y: number): Vector3 => from.clone().addScaledVector(along, distance).setY(y);
    const side = new Vector3(-along.z, 0, along.x);
    const middle = new Vector3(0, tallest * 0.28, 0);
    at(entry(reach * 1.55, 26 + reach * 0.05).addScaledVector(side, reach * 0.75), middle, 1, 38);
    at(entry(reach * 1.25, 30 + reach * 0.07).addScaledVector(side, reach * 0.30), middle, reach * 0.17, 40);
    at(entry(reach * 0.75, 34 + tallest * 0.5), ahead(length * 0.3, tallest * 0.12), reach * 0.21, 44);
    at(entry(90, 40 + tallest * 0.22), ahead(length * 0.5, 8), 62, 50);
    const dive = Math.min(length, 520);
    at(ahead(12, 13), ahead(110, 13), 46, 58);
    for (let d = 70; d < dive - 50; d += 60) at(ahead(d, 8.5), ahead(d + 110, 15), 33, 60);
    at(ahead(dive - 30, 12), tower.clone().setY(top * 0.5), 34, 56);
  } else {
    at(new Vector3(reach * 1.4, 40, reach * 1.4), tower.clone().setY(top * 0.4), 1);
  }

  const last = keys.at(-1)!;
  const start = Math.atan2(last.eye.x - tower.x, last.eye.z - tower.z);
  const radius = Math.max(58, Math.hypot(buildings[hero * 4 + 2], buildings[hero * 4 + 3]) * 2.4 + top * 0.35);
  const eyeLevel = top * 0.82 + 10;
  for (let step = 1; step <= 9; step++) {
    const a = start + step * 0.62;
    const r = radius * (step === 1 ? 1.35 : 1);
    const eye = new Vector3(tower.x + Math.sin(a) * r, Math.max(16, eyeLevel * Math.min(1, 0.55 + step * 0.15)), tower.z + Math.cos(a) * r);
    at(eye, tower.clone().setY(top * 0.78), Math.max(20, radius * 0.38), 48);
  }

  const away = start + 9 * 0.62 + 0.5;
  const outward = (distance: number, y: number, turn: number): Vector3 => new Vector3(Math.sin(away + turn) * distance, y, Math.cos(away + turn) * distance);
  const heart = new Vector3(0, tallest * 0.1, 0);
  at(outward(reach * 0.7, top + reach * 0.26, 0.15), tower.clone().lerp(heart, 0.6).setY(top * 0.4), reach * 0.15, 46);
  at(outward(reach * 1.25, reach * 0.52, 0.4), heart, reach * 0.15, 43);
  at(outward(reach * 1.62, reach * 0.66, 0.6), heart, reach * 0.1, 42);

  liftClear(keys, speeds, scene);
  return keys;
}

const scratchPose = { eye: new Vector3(), target: new Vector3() };

/** Give every stretch the time its length needs at the speed asked for the key it leads to. */
function schedule(keys: Key[], speeds: readonly number[]): void {
  for (let i = 1; i < keys.length; i++) keys[i].time = keys[i - 1].time + Math.max(0.9, keys[i - 1].eye.distanceTo(keys[i].eye) / speeds[i]);
}

/** Raise keys until the path between them clears every roof. Streets are clear by construction. */
function liftClear(keys: Key[], speeds: readonly number[], { grid, layout, height }: FlyoverScene): void {
  const scratch = new Uint32Array(128);
  for (let round = 0; round < 10; round++) {
    schedule(keys, speeds); // a lifted path is a longer one
    const duration = keys[keys.length - 1].time;
    const lift = new Float64Array(keys.length);
    for (let t = 0; t <= duration; t += 0.12) {
      const i = sampleKeys(keys, t, scratchPose.eye, scratchPose.target);
      const { x, y, z } = scratchPose.eye;
      if (Math.abs(x) > layout.width / 2 + CLEARANCE || Math.abs(z) > layout.depth / 2 + CLEARANCE) continue;
      const count = grid.near(x, z, y < 24 ? 2 : CLEARANCE, scratch);
      let roof = 0;
      for (let n = 0; n < count; n++) roof = Math.max(roof, height(scratch[n]));
      const missing = roof > 0 ? roof + CLEARANCE - y : 0;
      if (missing <= 0) continue;
      lift[i] = Math.max(lift[i], missing);
      lift[Math.min(i + 1, keys.length - 1)] = Math.max(lift[Math.min(i + 1, keys.length - 1)], missing);
    }
    if (lift.every((v) => v === 0)) return;
    keys.forEach((key, i) => (key.eye.y += lift[i] * 1.05));
  }
}

/** Cubic Hermite through the keys with finite-difference tangents: velocity never jumps. Returns the segment. */
export function sampleKeys(keys: readonly Key[], time: number, eye: Vector3, target: Vector3): number {
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1].time <= time) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const span = b.time - a.time;
  const t = Math.min(1, Math.max(0, (time - a.time) / span));
  const h1 = t * t * (3 - 2 * t);
  const h2 = t * (1 - t) * (1 - t) * span;
  const h3 = -t * t * (1 - t) * span;
  for (const axis of AXES) {
    eye[axis] = a.eye[axis] + (b.eye[axis] - a.eye[axis]) * h1 + tangent(keys, i, 'eye', axis) * h2 + tangent(keys, i + 1, 'eye', axis) * h3;
    target[axis] = a.target[axis] + (b.target[axis] - a.target[axis]) * h1 + tangent(keys, i, 'target', axis) * h2 + tangent(keys, i + 1, 'target', axis) * h3;
  }
  return i;
}
const AXES = ['x', 'y', 'z'] as const;

function tangent(keys: readonly Key[], k: number, point: 'eye' | 'target', axis: (typeof AXES)[number]): number {
  const before = keys[Math.max(0, k - 1)];
  const after = keys[Math.min(keys.length - 1, k + 1)];
  const slope = (after[point][axis] - before[point][axis]) / (after.time - before.time);
  if (point === 'target' || axis !== 'y' || before === keys[k] || after === keys[k]) return slope;
  // The eye's height never overshoots a key (Fritsch and Carlson), or a dive would end in the asphalt.
  const down = (keys[k].eye.y - before.eye.y) / (keys[k].time - before.time);
  const up = (after.eye.y - keys[k].eye.y) / (after.time - keys[k].time);
  if (down * up <= 0) return 0;
  return Math.sign(slope) * Math.min(Math.abs(slope), 3 * Math.min(Math.abs(down), Math.abs(up)));
}

export class Flyover implements Shot {
  private readonly eye = new Vector3();
  private readonly target = new Vector3();

  constructor(private readonly keys: readonly Key[]) {}

  get duration(): number {
    return this.keys[this.keys.length - 1].time;
  }

  sample(seconds: number, out: Pose): boolean {
    const i = sampleKeys(this.keys, seconds, this.eye, this.target);
    const a = this.keys[i];
    const b = this.keys[i + 1];
    const t = Math.min(1, Math.max(0, (seconds - a.time) / (b.time - a.time)));
    out.look(this.eye, this.target);
    out.fov = a.fov + (b.fov - a.fov) * t * t * (3 - 2 * t);
    return seconds < this.duration;
  }
}
