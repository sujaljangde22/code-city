import { Vector3 } from 'three';
import type { Pose } from './camera/pose';
import type { Shot } from './camera/rig';

const FOV = 42;
const UP = Math.tan((FOV * Math.PI) / 360);
const YAW = 0.34;
/** Radians to either side, and seconds for there and back. */
const DRIFT = 0.13;
const PERIOD = 110;
/** Where the tallest roof ends, from the middle of the picture (0) to its upper edge (1). Above it is room for a headline. */
const ROOFLINE = 0.2;
/** Roofs below this share of the tallest may lie outside the picture. */
const COUNTS = 0.4;
const CLOSEST = 160; // metres

/** `skyline`: x, y, z of the roofs at their highest ever, so the picture holds while the city grows. */
interface Framed { readonly skyline: Float32Array; readonly tallest: number }

/** Behind the start page: the skyline from just above its roofs, low in the picture, drifting slowly from side to side. */
export class Backdrop implements Shot {
  private readonly eye = new Vector3();
  private readonly target = new Vector3();
  private framedFor = 0;
  private distance = 0;
  private pitch = 0;
  private readonly height: number;

  constructor(readonly city: Framed, private readonly aspect: () => number, private readonly moving: boolean) {
    this.height = city.tallest * 1.06 + 6;
  }

  sample(seconds: number, out: Pose): boolean {
    const aspect = this.aspect();
    if (aspect !== this.framedFor) this.frame(aspect);
    const yaw = YAW + (this.moving ? DRIFT * Math.sin((seconds / PERIOD) * 2 * Math.PI) : 0);
    this.eye.set(Math.sin(yaw) * this.distance, this.height, Math.cos(yaw) * this.distance);
    this.target.set(0, this.height + Math.tan(this.pitch) * this.distance, 0);
    out.look(this.eye, this.target);
    out.fov = FOV;
    return true;
  }

  private frame(aspect: number): void {
    this.framedFor = aspect;
    const { height } = this;
    const { skyline, tallest } = this.city;
    const s = Math.sin(YAW);
    const c = Math.cos(YAW);
    const tall = tallest * COUNTS;
    this.distance = CLOSEST;
    for (let i = 0; i < skyline.length; i += 3) {
      if (skyline[i + 1] < tall) continue;
      const near = skyline[i] * s + skyline[i + 2] * c;
      const aside = Math.abs(skyline[i] * c - skyline[i + 2] * s);
      this.distance = Math.max(this.distance, near + aside / (UP * aspect * 0.94));
    }
    let top = -Infinity;
    for (let i = 0; i < skyline.length; i += 3) {
      const away = this.distance - (skyline[i] * s + skyline[i + 2] * c);
      if (away > 0) top = Math.max(top, (skyline[i + 1] - height) / away);
    }
    this.pitch = Math.atan(Number.isFinite(top) ? top : 0) - Math.atan(ROOFLINE * UP);
  }
}
