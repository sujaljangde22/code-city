import { Vector3, type PerspectiveCamera } from 'three';
import type { CameraMode, CameraState } from '../../types';
import { OrbitController, type Bounds } from './orbit';
import { damping, Pose, smootherstep } from './pose';
import { streetEntry, WalkController, type WalkWorld } from './walk';

/** A scripted camera path. `sample` returns false once it is over. */
export interface Shot { sample(seconds: number, out: Pose): boolean }

interface RigEvents {
  mode(mode: CameraMode): void;
  flyover(playing: boolean): void;
}

const REPORT_EVERY = 0.2;

/** Owns the camera: picks who drives it (orbit, walk or a flyover) and blends whenever the driver changes. */
export class Rig {
  readonly orbit = new OrbitController();
  readonly walk = new WalkController();
  private current: CameraMode = 'orbit';
  private readonly pose = new Pose();
  private readonly from = new Pose();
  private blend: { time: number; duration: number; lift: number } | null = null;
  private shot: Shot | null = null;
  private shotTime = 0;
  private readonly shotPose = new Pose();
  private readonly forward = new Vector3();
  private readonly spot = new Vector3();
  private readonly lastReported = new Pose();
  private sinceReport = 0;
  private moved = false;
  private world: WalkWorld | null = null;
  /** How far beside the middle of the picture the orbit's target stands: -1 is the left edge, 1 the right one. */
  private aside = 0;
  private asideGoal = 0;
  reducedMotion = false;

  constructor(private readonly camera: PerspectiveCamera, private readonly events: RigEvents, private readonly report: () => void) {}

  get mode(): CameraMode {
    return this.current;
  }

  get flying(): boolean {
    return this.shot !== null;
  }

  get playing(): Shot | null {
    return this.shot;
  }

  setCity(bounds: Bounds, world: WalkWorld, keep: boolean, aspect: number): void {
    this.orbit.setBounds(bounds);
    this.walk.setWorld(world);
    this.world = world;
    if (keep) return;
    this.endShot();
    this.changeMode('orbit');
    this.orbit.overview(aspect);
    this.blend = null;
    this.update(0);
  }

  overview(aspect: number, animate: boolean): void {
    this.endShot();
    if (animate) this.transition(1.4, this.current === 'walk' ? 6 : 0);
    else this.blend = null;
    this.orbit.overview(aspect);
    this.changeMode('orbit');
    if (!animate) this.update(0);
  }

  /** Panels cover the sides of the picture: show what is orbited in the middle of the rest. */
  setAside(share: number): void {
    this.asideGoal = share;
  }

  setMode(mode: CameraMode): void {
    if (mode === this.current && !this.shot) return;
    this.endShot();
    if (mode === this.current) return;
    if (mode === 'walk') {
      const { target } = this.orbit;
      this.camera.getWorldDirection(this.forward);
      const heading = Math.atan2(-this.forward.x, -this.forward.z);
      const entry = this.world ? streetEntry(this.world, target.x, target.z, heading) : { x: target.x, z: target.z, yaw: heading };
      this.walk.place(entry.x, entry.z, entry.yaw, 0.1);
    } else {
      // Rise from where the walker stood, still looking the same way.
      this.spot.copy(this.walk.position);
      const back = 130;
      this.forward.set(Math.sin(this.walk.yaw) * back, 85, Math.cos(this.walk.yaw) * back).add(this.spot);
      this.orbit.setState(this.forward, this.spot.setY(0));
    }
    this.transition(1.6, mode === 'walk' ? 0 : 6);
    this.changeMode(mode);
  }

  private changeMode(mode: CameraMode): void {
    if (mode === this.current) return;
    this.current = mode;
    this.walk.input.forward = this.walk.input.right = 0;
    this.events.mode(mode);
  }

  /** Start blending from wherever the camera is now. */
  private transition(duration: number, lift = 0): void {
    this.from.copy(this.pose);
    this.blend = this.reducedMotion ? null : { time: 0, duration, lift };
  }

  /** What a link should bring back: where the camera belongs now, even if it is still on its way there. */
  getState(): CameraState {
    const round = (v: number): number => Math.round(v * 1000) / 1000;
    const { position } = this.shot ? this.pose : this.current === 'walk' ? this.walk.pose : this.orbit.pose;
    const at: [number, number, number] = [round(position.x), round(position.y), round(position.z)];
    if (this.current === 'walk') return { mode: 'walk', position: at, target: [round(this.walk.yaw), round(this.walk.pitch), 0] };
    if (this.shot) {
      // A flyover has no target; use the point on its line of sight that orbiting could continue from.
      const t = this.shotTarget();
      return { mode: 'orbit', position: at, target: [round(t.x), round(t.y), round(t.z)] };
    }
    const { target } = this.orbit;
    return { mode: 'orbit', position: at, target: [round(target.x), round(target.y), round(target.z)] };
  }

  setState(state: CameraState, animate: boolean): void {
    this.endShot();
    if (animate) this.transition(1.4);
    else {
      this.blend = null;
      this.aside = this.asideGoal;
    }
    if (state.mode === 'walk') this.walk.place(state.position[0], state.position[2], state.target[0], state.target[1]);
    else this.orbit.setState(this.forward.fromArray(state.position), this.spot.fromArray(state.target));
    this.changeMode(state.mode);
    if (!animate) this.update(0);
  }

  focus(target: Vector3, distance: number, yaw: number): void {
    this.endShot();
    if (this.current === 'walk') return;
    this.orbit.focus(target, distance, yaw);
    if (this.reducedMotion) this.orbit.settle();
  }

  play(shot: Shot, animate = true): void {
    if (this.current === 'walk') this.changeMode('orbit');
    if (animate) this.transition(1.8);
    else this.blend = null;
    this.shot = shot;
    this.shotTime = 0;
    this.events.flyover(true);
  }

  private shotTarget(): Vector3 {
    this.forward.set(0, 0, -1).applyQuaternion(this.pose.rotation);
    const down = this.forward.y < -0.02 ? this.pose.position.y / -this.forward.y : 400;
    return this.spot.copy(this.pose.position).addScaledVector(this.forward, Math.min(Math.max(down, 30), 900));
  }

  /** Hand the camera back to orbiting exactly where the flyover left it. */
  endShot(): void {
    if (!this.shot) return;
    this.shot = null;
    const target = this.shotTarget();
    this.orbit.setState(this.pose.position, target);
    this.transition(0.9);
    this.events.flyover(false);
  }

  update(dt: number): void {
    let source: Pose;
    if (this.shot) {
      this.shotTime += dt;
      if (this.shot.sample(this.shotTime, this.shotPose)) source = this.shotPose;
      else {
        this.endShot();
        source = this.orbit.pose;
      }
    } else {
      const driver = this.current === 'walk' ? this.walk : this.orbit;
      driver.update(dt);
      source = driver.pose;
    }
    if (this.blend) {
      this.blend.time += dt;
      const t = Math.min(1, this.blend.time / this.blend.duration);
      this.pose.blend(this.from, source, smootherstep(t), this.blend.lift);
      if (t >= 1) this.blend = null;
    } else this.pose.copy(source);
    this.pose.apply(this.camera);
    this.shiftLens(dt);
    this.reportMotion(dt);
  }

  /**
   * Shifts the lens, as architects do: the camera neither moves nor turns, so towers stay upright and a link holds the
   * same view whatever panels are open.
   */
  private shiftLens(dt: number): void {
    const goal = this.current === 'orbit' && !this.shot ? this.asideGoal : 0;
    this.aside += (goal - this.aside) * (this.reducedMotion ? 1 : damping(5, dt));
    if (Math.abs(goal - this.aside) < 1e-4) this.aside = goal;
    const { camera } = this;
    camera.filmOffset = -this.aside * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect * camera.getFilmWidth();
  }

  /** At most five reports a second while moving, and one when the camera comes to rest. */
  private reportMotion(dt: number): void {
    const still = this.lastReported.position.distanceToSquared(this.pose.position) < 1e-4 && this.lastReported.rotation.angleTo(this.pose.rotation) < 1e-4;
    this.sinceReport += dt;
    if (still && !this.moved) return;
    if (this.sinceReport < REPORT_EVERY) return;
    this.sinceReport = 0;
    this.moved = !still;
    this.lastReported.copy(this.pose);
    this.report();
  }
}
