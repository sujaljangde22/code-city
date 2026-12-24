import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Float32BufferAttribute, InstancedInterleavedBuffer, Mesh, type RawShaderMaterial, type Vector3 } from 'three';
import type { Buildings } from './buildings';
import { instancesOf, type Fields } from './instances';
import { Order } from './order';

const MOST = 64;
const FADE_SECONDS = 0.25;

/**
 * Buildings that stand in front of the selected one turn to glass: they leave the solid pass and are drawn here, blended
 * and from far to near. Only the few on the line of sight are ever touched.
 */
export class Veils {
  readonly mesh: Mesh;
  private readonly buffer: InstancedInterleavedBuffer;
  private readonly stride: number;
  private readonly amounts = new Map<number, number>();
  private wanted: ReadonlySet<number> = new Set();

  constructor(private readonly buildings: Buildings) {
    const { box, fields, stride } = buildings.shapeOfGlass;
    this.stride = stride + 1;
    this.buffer = new InstancedInterleavedBuffer(new Float32Array(MOST * this.stride), this.stride).setUsage(DynamicDrawUsage) as InstancedInterleavedBuffer;
    const shape = new BufferGeometry();
    shape.setAttribute('position', new Float32BufferAttribute(box.position, 3));
    shape.setAttribute('normal', new Float32BufferAttribute(box.normal, 3));
    shape.setAttribute('aPart', new Float32BufferAttribute(box.part, 1));
    shape.setIndex(new BufferAttribute(box.index, 1));
    const own: Fields = [...fields, ['aVeil', stride, 1]];
    this.mesh = new Mesh(instancesOf(shape, this.buffer, own, 0, 0), buildings.glass);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = Order.Glass;
  }

  want(files: ReadonlySet<number>): void {
    this.wanted = files;
    for (const file of files) {
      if (this.amounts.has(file) || this.amounts.size >= MOST) continue;
      this.amounts.set(file, 0);
      this.buildings.setVeiled(file, true);
    }
  }

  /** `instant` skips the fade. */
  update(dt: number, eye: Vector3, instant: boolean): void {
    const { amounts, wanted, buildings, mesh, buffer } = this;
    const geometry = mesh.geometry as BufferGeometry & { instanceCount: number };
    for (const [file, now] of amounts) {
      const goal = wanted.has(file) ? 1 : 0;
      const step = instant ? 1 : dt / FADE_SECONDS;
      const next = goal > now ? Math.min(goal, now + step) : Math.max(goal, now - step);
      if (next > 0 || goal > 0) amounts.set(file, next);
      else {
        amounts.delete(file);
        buildings.setVeiled(file, false);
      }
    }
    geometry.instanceCount = amounts.size;
    if (amounts.size === 0) return;
    const { rects } = buildings;
    const away = (file: number): number => (rects[file * 4] - eye.x) ** 2 + (rects[file * 4 + 1] - eye.z) ** 2;
    [...amounts.keys()].sort((a, b) => away(b) - away(a)).forEach((file, i) => {
      buildings.copyInstance(file, buffer.array as Float32Array, i * this.stride);
      buffer.array[(i + 1) * this.stride - 1] = amounts.get(file)!;
    });
    buffer.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as RawShaderMaterial).dispose();
  }
}
