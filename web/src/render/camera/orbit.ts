import { Vector3 } from 'three';
import { clamp, damping, LENS, Pose } from './pose';

export interface Bounds {
  width: number;
  depth: number;
  tallest: number;
  /** x, y, z of everything the overview has to show: the roofs at their highest ever, so none leaves the frame in time. */
  skyline: Float32Array;
}

const MIN_PITCH = 0.035;
const MAX_PITCH = 1.54;
const FOCUS_PITCH = [0.52, 0.8] as const;
const OVERVIEW_PITCH = 0.17;
const CLOSEST = 20; // metres
const CLOSEST_OVERVIEW = 185; // metres

interface OrbitState { target: Vector3; yaw: number; pitch: number; distance: number }
const state = (): OrbitState => ({ target: new Vector3(), yaw: 0, pitch: 0.5, distance: 500 });

/** Turn, pan and zoom around a point in the city. Input moves the goal; the camera follows with damping. */
export class OrbitController {
  readonly pose = new Pose();
  private readonly now = state();
  private readonly goal = state();
  private readonly eye = new Vector3();
  private bounds: Bounds = { width: 500, depth: 400, tallest: 100, skyline: new Float32Array(0) };
  smooth = true;

  setBounds(bounds: Bounds): void {
    this.bounds = bounds;
  }

  private get reach(): number {
    return Math.hypot(this.bounds.width, this.bounds.depth);
  }

  /** In metres: from here even the largest city is small in the picture. */
  private get furthest(): number {
    return this.reach * 2.9 + 260;
  }

  /** The city seen from a hill: low enough for a skyline, high enough to read the streets. */
  overview(aspect: number): void {
    const { width, depth, tallest } = this.bounds;
    this.goal.yaw = 0.42;
    this.goal.pitch = OVERVIEW_PITCH;
    this.goal.target.set(0, 0, 0);
    // Aim low, for a skyline against the water, unless towers ask for more: then where the city fills the frame best.
    const low = Math.min(tallest * 0.2, Math.max(width, depth) * 0.03);
    this.goal.distance = Infinity;
    for (let y = low; y <= Math.max(low, tallest * 0.5); y += Math.max(4, tallest * 0.05)) {
      const distance = this.distanceToShowAll(aspect, y);
      if (distance >= this.goal.distance * 0.98) break;
      this.goal.distance = distance;
      this.goal.target.y = y;
    }
    this.goal.distance = Math.max(CLOSEST_OVERVIEW, this.goal.distance);
    this.settle();
  }

  /** The least distance from which the whole skyline fits into the frame, aiming `height` metres above the middle. */
  private distanceToShowAll(aspect: number, height: number): number {
    const { goal, bounds: { width, depth, skyline } } = this;
    const [sy, cy, sp, cp] = [Math.sin(goal.yaw), Math.cos(goal.yaw), Math.sin(goal.pitch), Math.cos(goal.pitch)];
    const up = Math.tan((LENS * Math.PI) / 360);
    // A phone held upright may lose the ends of the city: all of it would be a strip too small to read.
    const right = up * aspect * (aspect < 1 ? 1.2 : 0.96);
    let distance = 0;
    const show = (x: number, y: number, z: number): void => {
      const flat = x * sy + z * cy; // towards the eye
      const near = flat * cp + (y - height) * sp;
      const high = (y - height) * cp - flat * sp;
      distance = Math.max(distance, near + Math.abs(x * cy - z * sy) / right, near + Math.abs(high) / (up * 0.92));
    };
    for (const x of [-width / 2, width / 2]) for (const z of [-depth / 2, depth / 2]) show(x, 0, z);
    for (let i = 0; i < skyline.length; i += 3) show(skyline[i], skyline[i + 1], skyline[i + 2]);
    return distance;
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
    this.goal.distance = clamp(before * factor, CLOSEST, this.furthest);
    if (toward && factor < 1) this.goal.target.lerp(toward, 1 - this.goal.distance / before);
    this.constrain();
  }

  /** Where `focus` would look from if it kept its direction. */
  get angles(): { yaw: number; pitch: number } {
    return { yaw: this.goal.yaw, pitch: clamp(this.goal.pitch, FOCUS_PITCH[0], FOCUS_PITCH[1]) };
  }

  focus(target: Vector3, distance: number, yaw: number): void {
    this.goal.yaw = yaw;
    this.goal.target.copy(target);
    this.goal.distance = distance;
    this.goal.pitch = clamp(this.goal.pitch, FOCUS_PITCH[0], FOCUS_PITCH[1]);
    this.constrain();
  }

  /** Metres on the ground covered by one CSS pixel at the target. */
  metresPerPixel(height: number): number {
    return (2 * Math.tan((LENS * Math.PI) / 360) * this.now.distance) / height;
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
    this.goal.distance = clamp(this.goal.distance, CLOSEST, this.furthest);
  }

  private place(): void {
    const { target, yaw, pitch, distance } = this.now;
    const flat = Math.cos(pitch) * distance;
    this.eye.set(target.x + Math.sin(yaw) * flat, Math.max(2, target.y + Math.sin(pitch) * distance), target.z + Math.cos(yaw) * flat);
    this.pose.look(this.eye, target);
    this.pose.fov = LENS;
  }
}
