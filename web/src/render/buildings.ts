import {
  DataTexture, InstancedInterleavedBuffer, Mesh, NearestFilter, RGBAIntegerFormat, UnsignedByteType, Vector3,
  type BufferGeometry, type InstancedBufferGeometry, type RawShaderMaterial,
} from 'three';
import type { BuiltCity, BuiltDistrict } from '../data/cityWorker';
import { fireAt, type StateShape } from '../data/state';
import { blocksOf, distanceTo, type Blocks } from '../layout/blocks';
import { heightOf } from '../layout/scale';
import type { City } from '../types';
import { Detail, formMesh, type FormMesh } from './formMesh';
import { blockGeometries, type Fields } from './instances';
import { createMaterial } from './material';
import { Order } from './order';
import { FACADES, srgbToLinear, wallColor } from './palette';
import depthFragment from './shaders/depth.frag.glsl?raw';
import pickFragment from './shaders/pick.frag.glsl?raw';
import fragment from './shaders/building.frag.glsl?raw';
import vertex from './shaders/building.vert.glsl?raw';
import { NO_STATE, type Uniforms } from './uniforms';

export const enum Role { None = 0, Selected = 1, Related = 2 }

/** Per building: plot (x, z, half sizes), the tallest it ever is, form, file, and language + 32 role + 128 district, + VEILED while veils.ts draws it. */
const STRIDE = 8;
const FIELDS: Fields = [['aRect', 0, 4], ['aMassing', 4, 2], ['aFile', 6, 1], ['aInfo', 7, 1]];
const MASSING = 4;
const INFO = 7;
const ROLE_UNIT = 32;
const DISTRICT_UNIT = 128;
const VEILED = 2 ** 23; // the largest bit that a 32-bit float still counts exactly together with the others
const MOST_ABOVE_ROOF = 1.08; // masts, see building.vert.glsl
const ABOVE_ROOF = 10;
const BELOW_WATER = 7; // the reflection hangs from the sea and not from the street, so it is that much lower

/** Metres from the eye up to which a block is drawn in each level of detail; beyond the last it gets the least. */
const DETAIL_WITHIN: readonly (readonly [Detail, number])[] = [[Detail.Near, 200], [Detail.Middle, 480], [Detail.Far, 1500]];
/** At this distance every block counts as equally far. */
const HORIZON = 9000;

/** Every building of the city, drawn block by block and driven by the state texture. */
export class Buildings {
  readonly meshes: Mesh[];
  readonly pickMeshes: Mesh[];
  readonly depthMeshes: Mesh[];
  /** Material for buildings one can see through. */
  readonly glass: RawShaderMaterial;
  readonly rects: Float32Array;
  private readonly geometries: InstancedBufferGeometry[];
  private readonly blocks: Blocks;
  /** By `Detail`. */
  private readonly ranges: FormMesh['ranges'];
  /** Tallest building per block, in metres. */
  private readonly tops: number[] = [];
  private readonly instances: InstancedInterleavedBuffer;
  /** Where each file is in `instances`. */
  private readonly slots: Uint32Array;
  private readonly marked = new Set<number>();
  private readonly texture: DataTexture;
  private readonly texels: Uint32Array;
  private readonly shape: StateShape;

  constructor(city: City, built: BuiltCity, private readonly uniforms: Uniforms) {
    this.shape = built.shape;
    this.texels = built.table;
    this.texture = new DataTexture(
      new Uint8Array(built.table.buffer), built.shape.width, built.shape.height, RGBAIntegerFormat, UnsignedByteType,
    );
    this.texture.internalFormat = 'RGBA8UI';
    this.texture.minFilter = this.texture.magFilter = NearestFilter;
    this.texture.needsUpdate = true;

    const { buildings: rects, width, depth } = built.layout;
    this.rects = rects;
    const blocks = blocksOf(city.fileCount, (file, out) => out.set(rects.subarray(file * 4, file * 4 + 4)), width, depth);
    this.blocks = blocks;
    this.slots = new Uint32Array(city.fileCount);
    const data = new Float32Array(city.fileCount * STRIDE);
    blocks.order.forEach((file, slot) => {
      this.slots[file] = slot;
      data.set(rects.subarray(file * 4, file * 4 + 4), slot * STRIDE);
      data.set([built.peaks[file], built.forms[file]], slot * STRIDE + MASSING);
      data[slot * STRIDE + 6] = file;
      data[slot * STRIDE + INFO] = Math.min(city.files.lang[file], FACADES.length - 1) + city.files.district[file] * DISTRICT_UNIT;
    });
    this.instances = new InstancedInterleavedBuffer(data, STRIDE);

    const { shape, ranges } = formMesh();
    this.ranges = ranges;
    this.geometries = blockGeometries(shape, this.instances, FIELDS, blocks, (block) => {
      let peak = city.partial ? heightOf(Infinity) : 0;
      for (let slot = blocks.starts[block]; slot < blocks.starts[block + 1]; slot++) peak = Math.max(peak, built.peaks[blocks.order[slot]]);
      this.tops.push(peak);
      return peak * MOST_ABOVE_ROOF + ABOVE_ROOF;
    });
    for (const { boundingSphere } of this.geometries) boundingSphere!.radius += BELOW_WATER;

    const facade = {
      uWall: { value: FACADES.map((f) => new Vector3(...wallColor(f.wall))) },
      uLine: { value: FACADES.map((f) => new Vector3(...srgbToLinear(f.line))) },
    };
    this.meshes = this.draw(createMaterial(uniforms, { vertex, fragment, uniforms: facade, defines: { COLOR_PASS: 1 } }));
    this.glass = createMaterial(uniforms, { vertex, fragment, uniforms: facade, defines: { COLOR_PASS: 1, GLASS: 1 }, transparent: true, depthWrite: false });
    this.pickMeshes = this.draw(createMaterial(uniforms, { vertex, fragment: pickFragment, defines: { PICKING: 1 } }));
    this.depthMeshes = this.draw(createMaterial(uniforms, { vertex, fragment: depthFragment, colorWrite: false }));
  }

  claimUniforms(): void {
    this.uniforms.uState.value = this.texture;
    this.uniforms.uFilesPerRow.value = this.shape.filesPerRow;
    this.uniforms.uSnapshots.value = this.shape.snapshots;
  }

  private draw(material: RawShaderMaterial): Mesh[] {
    return this.geometries.map((geometry) => {
      const mesh = new Mesh(geometry, material);
      mesh.matrixAutoUpdate = false;
      return mesh;
    });
  }

  /**
   * Choose how much detail each block gets for an eye, and draw near blocks first, so that what they hide is never
   * shaded. For the light, `eye` is null: a shadow must not depend on where the camera was when it was cast. With `bare`
   * every building gets the least. Call before every pass with a viewpoint of its own.
   */
  face(eye: Vector3 | null, bare: boolean): void {
    this.geometries.forEach((geometry, block) => {
      const away = eye ? distanceTo(this.blocks, block, eye, this.tops[block]) : 0;
      const detail = eye ? DETAIL_WITHIN.find(([, metres]) => away < metres)?.[0] : Detail.Shadow;
      const { start, count } = this.ranges[bare ? Detail.Least : detail ?? Detail.Least];
      geometry.setDrawRange(start, count);
      this.meshes[block].renderOrder = Order.Buildings + Math.min(away / HORIZON, 1);
    });
  }

  /** Height in metres at a fractional snapshot, for collision and the camera. The GPU has its own copy of this rule. */
  heightAt(file: number, time: number): number {
    const S = this.shape.snapshots;
    const s0 = Math.min(S - 1, Math.floor(time));
    const f = time - s0;
    const a = (this.texels[file * S + s0] & 0xffff) / 100;
    const b = (this.texels[file * S + Math.min(S - 1, s0 + 1)] & 0xffff) / 100;
    if (a > 0 && b > 0) return a + (b - a) * f;
    const eased = f * f * (3 - 2 * f);
    return b > 0 ? b * eased : a * (1 - eased);
  }

  /** How fiercely a file burns in a snapshot, 0..1. */
  heatAt(file: number, snapshot: number): number {
    return fireAt(this.texels[file * this.shape.snapshots + snapshot]);
  }

  addDistrict(built: BuiltDistrict): void {
    const S = this.shape.snapshots;
    this.texels.set(built.table, built.firstFile * S);
    const data = this.instances.array as Float32Array;
    for (let row = 0; row < built.rows; row++) data.set([built.peaks[row], built.forms[row]], this.slots[built.firstFile + row] * STRIDE + MASSING);
    this.instances.addUpdateRange(0, data.length); // a district may be spread over all blocks
    this.instances.needsUpdate = true;
    // Update ranges count array elements, and each must stay within one texture row.
    const rowTexels = this.shape.width;
    let texel = built.firstFile * S;
    const end = texel + built.table.length;
    while (texel < end) {
      const stop = Math.min(end, (Math.floor(texel / rowTexels) + 1) * rowTexels);
      this.texture.addUpdateRange(texel * 4, (stop - texel) * 4);
      texel = stop;
    }
    this.texture.needsUpdate = true;
  }

  /** All GPU copies are gone; pending updates of single districts would now restore only those. */
  contextRestored(): void {
    this.texture.clearUpdateRanges();
    this.texture.needsUpdate = true;
  }

  setRoles(selected: number | null, related: Iterable<number>): void {
    for (const file of this.marked) this.setRole(file, Role.None);
    this.marked.clear();
    for (const file of related) this.setRole(file, Role.Related);
    if (selected !== null) this.setRole(selected, Role.Selected);
  }

  /** What a mesh of single buildings needs to draw them with this vertex shader. */
  get shapeOfGlass(): { shape: BufferGeometry; fields: Fields; stride: number } {
    return { shape: formMesh([Detail.Middle]).shape, fields: FIELDS, stride: STRIDE };
  }

  copyInstance(file: number, out: Float32Array, at: number): void {
    const from = this.slots[file] * STRIDE;
    for (let i = 0; i < STRIDE; i++) out[at + i] = this.instances.array[from + i];
    if (out[at + INFO] >= VEILED) out[at + INFO] -= VEILED;
  }

  /** Leave a building out of the solid and the picking pass, or take it back. Its shadow stays. */
  setVeiled(file: number, veiled: boolean): void {
    const data = this.instances.array as Float32Array;
    const at = this.slots[file] * STRIDE + INFO;
    if (veiled === data[at] >= VEILED) return;
    data[at] += veiled ? VEILED : -VEILED;
    this.instances.addUpdateRange(at, 1);
    this.instances.needsUpdate = true;
  }

  private setRole(file: number, role: Role): void {
    const data = this.instances.array as Float32Array;
    const at = this.slots[file] * STRIDE + INFO;
    const district = Math.floor(data[at] / DISTRICT_UNIT);
    data[at] = (data[at] % ROLE_UNIT) + role * ROLE_UNIT + district * DISTRICT_UNIT;
    if (role !== Role.None) this.marked.add(file);
    this.instances.addUpdateRange(at, 1);
    this.instances.needsUpdate = true;
  }

  dispose(): void {
    for (const geometry of this.geometries) geometry.dispose();
    this.texture.dispose();
    for (const [mesh] of [this.meshes, this.pickMeshes, this.depthMeshes]) (mesh?.material as RawShaderMaterial | undefined)?.dispose();
    if (this.uniforms.uState.value === this.texture) this.uniforms.uState.value = NO_STATE;
  }
}
