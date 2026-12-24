import {
  BufferAttribute, BufferGeometry, DataTexture, Float32BufferAttribute, InstancedInterleavedBuffer, Mesh, NearestFilter, RGBAIntegerFormat,
  UnsignedByteType, Vector3, Vector4, type InstancedBufferGeometry, type RawShaderMaterial,
} from 'three';
import type { BuiltCity, BuiltDistrict } from '../data/cityWorker';
import { fireAt, type StateShape } from '../data/state';
import { blocksOf, BOUNDS_STRIDE, type Blocks } from '../layout/blocks';
import { heightOf } from '../layout/scale';
import type { City } from '../types';
import { blockGeometries, type Fields } from './instances';
import { createMaterial } from './material';
import { FACADES, wallColor } from './palette';
import depthFragment from './shaders/depth.frag.glsl?raw';
import pickFragment from './shaders/pick.frag.glsl?raw';
import fragment from './shaders/building.frag.glsl?raw';
import vertex from './shaders/building.vert.glsl?raw';
import { NO_STATE, type Uniforms } from './uniforms';

export const enum Role { None = 0, Selected = 1, Related = 2 }

/** Boxes that make up every building: three stacked tiers, two rooftop units and a mast. See massing.glsl. */
const PARTS = 6;
const TIER_PARTS = 3;

/** Per building: plot (x, z, half sizes), two ledges, file, and language + 32 role + 128 district, + VEILED while veils.ts draws it. */
const STRIDE = 8;
const FIELDS: Fields = [['aRect', 0, 4], ['aLedges', 4, 2], ['aFile', 6, 1], ['aInfo', 7, 1]];
const INFO = 7;
const ROLE_UNIT = 32;
const DISTRICT_UNIT = 128;
const VEILED = 2 ** 23; // the largest bit that a 32-bit float still counts exactly together with the others
const MOST_ABOVE_ROOF = 1.11; // masts, see massing.glsl
const ABOVE_ROOF = 10;
const BELOW_WATER = 7; // the reflection hangs from the sea and not from the street, so it is that much lower

/** Unit boxes without a bottom: x and z in -1..1, y in 0..1. */
export function unitBoxes(parts: number): { position: Float32Array; normal: Float32Array; part: Float32Array; index: Uint16Array } {
  const faces = [
    { n: [0, 1, 0], c: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
    { n: [1, 0, 0], c: [[1, 0, 1], [1, 0, -1], [1, 1, -1], [1, 1, 1]] },
    { n: [-1, 0, 0], c: [[-1, 0, -1], [-1, 0, 1], [-1, 1, 1], [-1, 1, -1]] },
    { n: [0, 0, 1], c: [[-1, 0, 1], [1, 0, 1], [1, 1, 1], [-1, 1, 1]] },
    { n: [0, 0, -1], c: [[1, 0, -1], [-1, 0, -1], [-1, 1, -1], [1, 1, -1]] },
  ];
  const position: number[] = [];
  const normal: number[] = [];
  const part: number[] = [];
  const index: number[] = [];
  for (let p = 0; p < parts; p++) {
    for (const face of faces) {
      const v = position.length / 3;
      for (const corner of face.c) {
        position.push(...corner);
        normal.push(...face.n);
        part.push(p);
      }
      index.push(v, v + 1, v + 2, v, v + 2, v + 3);
    }
  }
  return { position: Float32Array.from(position), normal: Float32Array.from(normal), part: Float32Array.from(part), index: Uint16Array.from(index) };
}

/**
 * Index lists of the parts, one after another: all faces, then four lists of the roofs with only those two walls that
 * an eye beyond a block's corner can see. Walls stand along the axes, so which ones is exact and not a guess.
 */
const WHOLE = PARTS * 5 * 6;
const CORNER = PARTS * 3 * 6;
function facingIndex(all: Uint16Array): Uint16Array {
  const lists = [...all];
  // Faces of a box: roof, +x, -x, +z, -z.
  for (const walls of [[1, 3], [1, 4], [2, 3], [2, 4]]) {
    for (let part = 0; part < PARTS; part++) for (const face of [0, ...walls]) lists.push(...all.subarray((part * 5 + face) * 6, (part * 5 + face + 1) * 6));
  }
  return Uint16Array.from(lists);
}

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
      data.set(built.ledges.subarray(file * 2, file * 2 + 2), slot * STRIDE + 4);
      data[slot * STRIDE + 6] = file;
      data[slot * STRIDE + INFO] = Math.min(city.files.lang[file], FACADES.length - 1) + city.files.district[file] * DISTRICT_UNIT;
    });
    this.instances = new InstancedInterleavedBuffer(data, STRIDE);

    const box = unitBoxes(PARTS);
    const shape = new BufferGeometry();
    shape.setAttribute('position', new Float32BufferAttribute(box.position, 3));
    shape.setAttribute('normal', new Float32BufferAttribute(box.normal, 3));
    shape.setAttribute('aPart', new Float32BufferAttribute(box.part, 1));
    shape.setIndex(new BufferAttribute(facingIndex(box.index), 1));
    this.geometries = blockGeometries(shape, this.instances, FIELDS, blocks, (block) => {
      let peak = city.partial ? heightOf(Infinity) : 0;
      for (let slot = blocks.starts[block]; slot < blocks.starts[block + 1]; slot++) peak = Math.max(peak, built.peaks[blocks.order[slot]]);
      return peak * MOST_ABOVE_ROOF + ABOVE_ROOF;
    });
    for (const { boundingSphere } of this.geometries) boundingSphere!.radius += BELOW_WATER;

    const facade = {
      uWall: { value: FACADES.map((f) => new Vector3(...wallColor(f.color))) },
      uFacade: { value: FACADES.map((f) => new Vector4(f.bay, f.window[0], f.window[1], f.glass)) },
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
   * Leave out the walls that nobody at (x, z) can see, and with `bare` everything on the roofs, which is half of all
   * corners. Call before every pass with a viewpoint of its own.
   */
  face(x: number, z: number, bare: boolean): void {
    const { bounds } = this.blocks;
    const share = bare ? TIER_PARTS / PARTS : 1; // the tiers come first in every list
    this.geometries.forEach((geometry, b) => {
      const o = b * BOUNDS_STRIDE;
      const east = x > bounds[o + 2];
      const south = z > bounds[o + 3];
      if ((east || x < bounds[o]) && (south || z < bounds[o + 1])) geometry.setDrawRange(WHOLE + ((east ? 0 : 2) + (south ? 0 : 1)) * CORNER, CORNER * share);
      else geometry.setDrawRange(0, WHOLE * share);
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
    for (let row = 0; row < built.rows; row++) data.set(built.ledges.subarray(row * 2, row * 2 + 2), this.slots[built.firstFile + row] * STRIDE + 4);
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
  get shapeOfGlass(): { box: ReturnType<typeof unitBoxes>; fields: Fields; stride: number } {
    return { box: unitBoxes(PARTS), fields: FIELDS, stride: STRIDE };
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
