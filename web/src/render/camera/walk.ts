import { Euler, Vector3 } from 'three';
import { collide, type SpatialGrid } from '../../layout/spatial';
import { clamp, damping, Pose } from './pose';

export const EYE_HEIGHT = 1.7;
const PAVEMENT = 0.14;
const RADIUS = 0.45;
const WALK_SPEED = 5.5; // brisker than life: a city block should not take a minute
const RUN_SPEED = 17;
const FOV = 66;
const SHORE = 20;

export interface WalkWorld {
  rects: Float32Array;
  grid: SpatialGrid;
  width: number;
  depth: number;
  stands(file: number): boolean;
  /** District slabs; the streets run around them. */
  districts: Float32Array;
}

/**
 * A spot on a pavement beside a street and the direction along it closest to `heading`: near (x, z), but rather a bit
 * further away than where nothing stands.
 */
export function streetEntry({ districts, grid, stands }: Pick<WalkWorld, 'districts' | 'grid' | 'stands'>, x: number, z: number, heading: number): { x: number; z: number; yaw: number } {
  const seen = new Uint32Array(LIVELY);
  const buildingsAhead = (px: number, pz: number, yaw: number): number => {
    const n = grid.near(px - Math.sin(yaw) * VISTA, pz - Math.cos(yaw) * VISTA, VISTA, seen);
    return new Set(seen.subarray(0, n).filter(stands)).size;
  };
  let best = { x, z, yaw: heading };
  let nearest = Infinity;
  for (let i = 0; i < districts.length; i += 4) {
    const [cx, cz, hw, hd] = districts.subarray(i, i + 4);
    if (hw <= 0) continue;
    for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const px = nx !== 0 ? cx + nx * (hw + KERB) : clamp(x, cx - hw * 0.8, cx + hw * 0.8);
      const pz = nz !== 0 ? cz + nz * (hd + KERB) : clamp(z, cz - hd * 0.8, cz + hd * 0.8);
      const along = nx !== 0 ? 0 : Math.PI / 2;
      const yaw = Math.cos(along - heading) >= 0 ? along : along + Math.PI;
      const distance = Math.hypot(px - x, pz - z);
      if (distance >= nearest) continue;
      const detour = distance + WORTH * (1 - Math.min(1, buildingsAhead(px, pz, yaw) / LIVELY));
      if (detour >= nearest) continue;
      nearest = detour;
      best = { x: px, z: pz, yaw };
    }
  }
  return best;
}
const KERB = 2.5;
const VISTA = 45; // metres: half of how far ahead a street is judged
const LIVELY = 24; // buildings: more do not make a street livelier
const WORTH = 500; // metres one would go for a lively street instead of an empty one

/** A person on foot: looks with the mouse, moves with the keys, slides along walls. */
export class WalkController {
  readonly pose = new Pose();
  yaw = 0;
  pitch = 0;
  private readonly at = new Float64Array(2);
  private readonly scratch = new Uint32Array(64);
  private readonly euler = new Euler(0, 0, 0, 'YXZ');
  private vx = 0;
  private vz = 0;
  private stride = 0;
  private world: WalkWorld | null = null;
  bob = true;
  /** -1..1 each, set by the keyboard. */
  readonly input = { right: 0, forward: 0, run: false };

  setWorld(world: WalkWorld | null): void {
    this.world = world;
  }

  look(yaw: number, pitch: number): void {
    this.yaw -= yaw;
    this.pitch = clamp(this.pitch - pitch, -1.45, 1.45);
  }

  /** Stand at a spot, or at the nearest free one. */
  place(x: number, z: number, yaw: number, pitch: number): void {
    this.at[0] = x;
    this.at[1] = z;
    this.vx = this.vz = 0;
    this.yaw = yaw;
    this.pitch = clamp(pitch, -1.45, 1.45);
    this.settle();
    this.write();
  }

  get position(): Vector3 {
    return this.pose.position;
  }

  get moving(): boolean {
    return Math.hypot(this.vx, this.vz) > 0.05;
  }

  update(dt: number): void {
    const { input } = this;
    const speed = input.run ? RUN_SPEED : WALK_SPEED;
    const length = Math.hypot(input.right, input.forward) || 1;
    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    const right = (input.right / length) * speed;
    const forward = (input.forward / length) * speed;
    const k = damping(11, dt);
    this.vx += (right * c - forward * s - this.vx) * k;
    this.vz += (-right * s - forward * c - this.vz) * k;
    // Short steps, so that running never jumps through a thin wall.
    const steps = Math.ceil((Math.hypot(this.vx, this.vz) * dt) / RADIUS) || 1;
    for (let i = 0; i < steps; i++) {
      this.at[0] += (this.vx * dt) / steps;
      this.at[1] += (this.vz * dt) / steps;
      this.settle();
    }
    this.stride += Math.hypot(this.vx, this.vz) * dt;
    this.write();
  }

  private settle(): void {
    const { world, at } = this;
    if (!world) return;
    collide(at, RADIUS, world.rects, world.grid, world.stands, this.scratch);
    at[0] = clamp(at[0], -world.width / 2 - SHORE, world.width / 2 + SHORE);
    at[1] = clamp(at[1], -world.depth / 2 - SHORE, world.depth / 2 + SHORE);
  }

  private write(): void {
    const speed = Math.hypot(this.vx, this.vz);
    const sway = this.bob ? 0.035 * Math.min(1, speed / WALK_SPEED) * Math.sin(this.stride * 2.4) : 0;
    this.pose.position.set(this.at[0], PAVEMENT + EYE_HEIGHT + sway, this.at[1]);
    this.pose.rotation.setFromEuler(this.euler.set(this.pitch, this.yaw, 0));
    this.pose.fov = FOV;
  }
}
