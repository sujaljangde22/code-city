import { Matrix4, Quaternion, Vector3, type PerspectiveCamera } from 'three';

const UP = new Vector3(0, 1, 0);
const matrix = new Matrix4();

/** Upright field of view in degrees of the views from outside the city: a long lens keeps towers upright and brings the skyline together. */
export const LENS = 30;

/** Where the camera is and what it sees. Every controller fills one of these; the rig blends them. */
export class Pose {
  readonly position = new Vector3();
  readonly rotation = new Quaternion();
  fov = 45;

  look(position: Vector3, target: Vector3): this {
    this.position.copy(position);
    this.rotation.setFromRotationMatrix(matrix.lookAt(position, target, UP));
    return this;
  }

  copy(other: Pose): this {
    this.position.copy(other.position);
    this.rotation.copy(other.rotation);
    this.fov = other.fov;
    return this;
  }

  /** `t` = 0 keeps `from`, 1 gives `to`. `lift` metres of arc keep a long move above the roofs. */
  blend(from: Pose, to: Pose, t: number, lift = 0): this {
    this.position.lerpVectors(from.position, to.position, t);
    this.position.y += lift * 4 * t * (1 - t);
    this.rotation.slerpQuaternions(from.rotation, to.rotation, t);
    this.fov = from.fov + (to.fov - from.fov) * t;
    return this;
  }

  apply(camera: PerspectiveCamera): void {
    camera.position.copy(this.position);
    camera.quaternion.copy(this.rotation);
    camera.fov = this.fov;
  }
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const smootherstep = (t: number): number => t * t * t * (t * (6 * t - 15) + 10);
/** Share of the way to go this frame so that motion looks the same at any frame rate. */
export const damping = (rate: number, dt: number): number => 1 - Math.exp(-rate * dt);
