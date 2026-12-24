import { Vector3 } from 'three';
import { clamp, damping, Pose } from './pose';

export interface Bounds { width: number; depth: number; tallest: number }

const MIN_PITCH = 0.035;
const MAX_PITCH = 1.54;
const FOV = 42;

interface OrbitState { target: Vector3; yaw: number; pitch: number; distance: number }
const state = (): OrbitState => ({ target: new Vector3(), yaw: 0, pitch: 0.5, distance: 500 });

/** Turn, pan and zoom around a point in the city. Input moves the goal; the camera follows with damping. */
export class OrbitController {
  readonly pose = new Pose();
  private readonly now = state();
  private readonly goal = state();
  private readonly eye = new Vector3();
  private bounds: Bounds = { width: 500, depth: 400, tallest: 100 };
  smooth = true;

  setBounds(bounds: Bounds): void {
    this.bounds = bounds;
  }

  private get reach(): number {
    return Math.hypot(this.bounds.width, this.bounds.depth);
  }

  /** The city seen from a hill: low enough for a skyline, high enough to read the streets. */
  overview(aspect: number): void {
    const { width, depth, tallest } = this.bounds;
    const fit = Math.max(width / Math.min(aspect, 2.1), depth * 0.9, 150);
    this.goal.target.set(0, Math.min(tallest * 0.2, fit * 0.03), 0);
    this.goal.yaw = 0.42;
    this.goal.pitch = 0.285;
    this.goal.distance = fit * 1.36 + 50;
    this.settle();
  }

  settle(): void {
    this.constrain();
    this.now.target.copy(this.goal.target);
    this.now.yaw = this.goal.yaw;
    this.now.pitch = this.goal.pitch;
    this.now.distance = this.goal.distance;
    this.place();
  }

  /** Radians. */
  turn(yaw: number, pitch: number): void {
    this.goal.yaw -= yaw;
    this.goal.pitch = clamp(this.goal.pitch + pitch, MIN_PITCH, MAX_PITCH);
  }

  /** Metres along the ground, right and away from the viewer. */
  pan(right: number, forward: number): void {
    const s = Math.sin(this.goal.yaw);
    const c = Math.cos(this.goal.yaw);
    this.goal.target.x += right * c - forward * s;
    this.goal.target.z += -right * s - forward * c;
    this.constrain();
  }

  /** `factor` below 1 comes closer. `toward` is a ground point that stays under the cursor. */
  zoom(factor: number, toward?: Vector3): void {
    const before = this.goal.distance;
    this.goal.distance = clamp(before * factor, 14, this.reach * 1.9 + 260);
    if (toward && factor < 1) this.goal.target.lerp(toward, 1 - this.goal.distance / before);
    this.constrain();
  }

  focus(target: Vector3, distance: number): void {
    this.goal.target.copy(target);
    this.goal.distance = distance;
    this.goal.pitch = clamp(this.goal.pitch, 0.3, 0.75);
    this.constrain();
  }

  /** Metres on the ground covered by one CSS pixel at the target. */
  metresPerPixel(height: number): number {
    return (2 * Math.tan((FOV * Math.PI) / 360) * this.now.distance) / height;
  }

  setState(position: Vector3, target: Vector3): void {
    const d = this.eye.subVectors(position, target);
    this.goal.target.copy(target);
    this.goal.distance = Math.max(1, d.length());
    this.goal.pitch = Math.asin(clamp(d.y / this.goal.distance, -1, 1));
    this.goal.yaw = Math.atan2(d.x, d.z);
    this.settle();
  }

  get target(): Vector3 {
    return this.now.target;
  }

  update(dt: number): void {
    const { now, goal } = this;
    const k = this.smooth ? damping(9, dt) : 1;
    now.target.lerp(goal.target, k);
    now.yaw += (goal.yaw - now.yaw) * k;
    now.pitch += (goal.pitch - now.pitch) * k;
    now.distance *= Math.pow(goal.distance / now.distance, k);
    this.place();
  }

  private constrain(): void {
    const { width, depth, tallest } = this.bounds;
    const { target } = this.goal;
    target.x = clamp(target.x, -width / 2, width / 2);
    target.z = clamp(target.z, -depth / 2, depth / 2);
    target.y = clamp(target.y, 0, tallest);
    this.goal.pitch = clamp(this.goal.pitch, MIN_PITCH, MAX_PITCH);
    this.goal.distance = clamp(this.goal.distance, 14, this.reach * 1.9 + 260);
  }

  private place(): void {
    const { target, yaw, pitch, distance } = this.now;
    const flat = Math.cos(pitch) * distance;
    this.eye.set(target.x + Math.sin(yaw) * flat, Math.max(2, target.y + Math.sin(pitch) * distance), target.z + Math.cos(yaw) * flat);
    this.pose.look(this.eye, target);
    this.pose.fov = FOV;
  }
}
