import {
  BufferAttribute, DataTexture, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, IntType, Mesh,
  NearestFilter, RGBAIntegerFormat, UnsignedByteType, Vector3, Vector4, type RawShaderMaterial,
} from 'three';
import type { BuiltCity, BuiltDistrict } from '../data/cityWorker';
import type { StateShape } from '../data/state';
import type { City } from '../types';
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

/** Every building of the city: one instanced draw call per pass, driven by the state texture. */
export class Buildings {
  readonly mesh: Mesh;
  readonly pickMesh: Mesh;
  readonly depthMesh: Mesh;
  private readonly geometry = new InstancedBufferGeometry();
  private readonly texture: DataTexture;
  private readonly texels: Uint32Array;
  private readonly info: Uint8Array;
  private readonly infoAttribute: InstancedBufferAttribute;
  private readonly ledges: InstancedBufferAttribute;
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

    const box = unitBoxes(PARTS);
    const { geometry } = this;
    geometry.setAttribute('position', new Float32BufferAttribute(box.position, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(box.normal, 3));
    geometry.setAttribute('aPart', new Float32BufferAttribute(box.part, 1));
    geometry.setIndex(new BufferAttribute(box.index, 1));
    geometry.setAttribute('aRect', new InstancedBufferAttribute(built.layout.buildings, 4));
    this.ledges = new InstancedBufferAttribute(built.ledges, 2);
    geometry.setAttribute('aLedges', this.ledges);
    this.info = new Uint8Array(city.fileCount * 4);
    for (let i = 0; i < city.fileCount; i++) {
      this.info[i * 4] = Math.min(city.files.lang[i], FACADES.length - 1);
      this.info[i * 4 + 2] = city.files.district[i] & 255;
      this.info[i * 4 + 3] = city.files.district[i] >> 8;
    }
    this.infoAttribute = new InstancedBufferAttribute(this.info, 4);
    this.infoAttribute.gpuType = IntType;
    geometry.setAttribute('aInfo', this.infoAttribute);
    geometry.instanceCount = city.fileCount;

    const facade = {
      uWall: { value: FACADES.map((f) => new Vector3(...wallColor(f.color))) },
      uFacade: { value: FACADES.map((f) => new Vector4(f.bay, f.window[0], f.window[1], f.glass)) },
    };
    this.mesh = this.add(createMaterial(uniforms, { vertex, fragment, uniforms: facade, defines: { COLOR_PASS: 1 } }));
    this.pickMesh = this.add(createMaterial(uniforms, { vertex, fragment: pickFragment, defines: { PICKING: 1 } }));
    this.depthMesh = this.add(createMaterial(uniforms, { vertex, fragment: depthFragment, colorWrite: false }));
  }

  claimUniforms(): void {
    this.uniforms.uState.value = this.texture;
    this.uniforms.uFilesPerRow.value = this.shape.filesPerRow;
    this.uniforms.uSnapshots.value = this.shape.snapshots;
  }

  private add(material: RawShaderMaterial): Mesh {
    const mesh = new Mesh(this.geometry, material);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    return mesh;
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

  addDistrict(built: BuiltDistrict): void {
    const S = this.shape.snapshots;
    this.texels.set(built.table, built.firstFile * S);
    (this.ledges.array as Float32Array).set(built.ledges, built.firstFile * 2);
    this.ledges.addUpdateRange(built.firstFile * 2, built.ledges.length);
    this.ledges.needsUpdate = true;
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
    for (let i = 1; i < this.info.length; i += 4) this.info[i] = Role.None;
    for (const file of related) this.info[file * 4 + 1] = Role.Related;
    if (selected !== null) this.info[selected * 4 + 1] = Role.Selected;
    this.infoAttribute.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.texture.dispose();
    for (const mesh of [this.mesh, this.pickMesh, this.depthMesh]) (mesh.material as RawShaderMaterial).dispose();
    if (this.uniforms.uState.value === this.texture) this.uniforms.uState.value = NO_STATE;
  }
}
