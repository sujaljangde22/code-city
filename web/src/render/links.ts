import {
  BufferAttribute, BufferGeometry, CustomBlending, Float32BufferAttribute, GreaterDepth, Group, InstancedBufferAttribute, InstancedBufferGeometry,
  IntType, LessEqualDepth, MaxEquation, Mesh, OneFactor, type RawShaderMaterial,
} from 'three';
import { RIBBON_STRIDE, type RouteRequest, type Streets } from '../layout/streets';
import type { CityLayout } from '../layout/treemap';
import type { City } from '../types';
import { createMaterial } from './material';
import { Order } from './order';
import roadFragment from './shaders/road.frag.glsl?raw';
import roadVertex from './shaders/road.vert.glsl?raw';
import tunnelFragment from './shaders/tunnel.frag.glsl?raw';
import tunnelVertex from './shaders/tunnel.vert.glsl?raw';
import type { Uniforms } from './uniforms';

const HIDDEN_COUPLING = 1;
const TUBE_STEPS = 48;
const TUBE_SIDES = 10;
const GROW_SPEED = 900; // metres per second
const add = { blending: CustomBlending, blendSrc: OneFactor, blendDst: OneFactor, depthWrite: false, transparent: true } as const;
/** The brighter one wins, so roads that share a stretch of street do not add up. */
const brightest = { ...add, blendEquation: MaxEquation } as const;

/** Imports and hidden coupling of the selected file: roads on the street, tunnels under it. Moving in time costs one uniform. */
export class Links {
  readonly group = new Group();
  private readonly flow = { value: 0 };
  private readonly reach = { value: 0 };
  private readonly road: RawShaderMaterial;
  private readonly roadBehind: RawShaderMaterial;
  private readonly tunnel: RawShaderMaterial;
  private readonly tube = tubeGeometry();
  private partners: { file: number; mask: Uint32Array }[] = [];
  private coupled: number[] = [];

  constructor(private readonly city: City, private readonly layout: CityLayout, uniforms: Uniforms) {
    const own = { uFlowTime: this.flow, uReach: this.reach };
    this.road = createMaterial(uniforms, { vertex: roadVertex, fragment: roadFragment, uniforms: { ...own, uHidden: { value: 0 } }, depthFunc: LessEqualDepth, ...brightest });
    this.roadBehind = createMaterial(uniforms, { vertex: roadVertex, fragment: roadFragment, uniforms: { ...own, uHidden: { value: 1 } }, depthFunc: GreaterDepth, ...brightest });
    this.tunnel = createMaterial(uniforms, { vertex: tunnelVertex, fragment: tunnelFragment, uniforms: own, ...add });
  }

  get swatches(): Mesh[] {
    return [this.road, this.roadBehind, this.tunnel].map((material) => new Mesh(this.tube, material));
  }

  /** Collect the file's partners and draw its tunnels. The answer is what the worker needs to route the roads. */
  select(file: number): RouteRequest {
    this.clear();
    const { imports, coupling } = this.city;
    const outgoing = new Map<number, Uint32Array>();
    const incoming = new Map<number, Uint32Array>();
    for (let e = 0; e < imports.src.length; e++) {
      const out = imports.src[e] === file;
      if (!out && imports.dst[e] !== file) continue;
      const other = out ? imports.dst[e] : imports.src[e];
      const map = out ? outgoing : incoming;
      let mask = map.get(other);
      if (!mask) map.set(other, (mask = new Uint32Array(4)));
      for (let s = imports.from[e]; s <= imports.to[e]; s++) mask[s >> 5] |= 1 << (s & 31);
    }
    this.partners = [...outgoing, ...incoming].map(([other, mask]) => ({ file: other, mask }));

    const pairs: number[] = [];
    for (let p = 0; p < coupling.a.length; p++) {
      if (coupling.kind[p] === HIDDEN_COUPLING && (coupling.a[p] === file || coupling.b[p] === file)) pairs.push(p);
    }
    this.coupled = pairs.map((p) => (coupling.a[p] === file ? coupling.b[p] : coupling.a[p]));
    if (pairs.length > 0) this.group.add(this.tunnels(file, pairs));
    this.reach.value = 0;
    return { file, outgoing: pack(outgoing), incoming: pack(incoming) };
  }

  private tunnels(file: number, pairs: number[]): Mesh {
    const { coupling, files } = this.city;
    const { buildings } = this.layout;
    const ends = new Float32Array(pairs.length * 4);
    const ids = new Int32Array(pairs.length * 4);
    pairs.forEach((_, i) => {
      const other = this.coupled[i];
      ends.set([buildings[file * 4], buildings[file * 4 + 1], buildings[other * 4], buildings[other * 4 + 1]], i * 4);
      ids.set([file, files.district[file], other, files.district[other]], i * 4);
    });
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', this.tube.getAttribute('position'));
    geometry.setIndex(this.tube.getIndex());
    geometry.setAttribute('aEnds', new InstancedBufferAttribute(ends, 4));
    geometry.setAttribute('aCoupling', new InstancedBufferAttribute(Float32Array.from(pairs, (p) => coupling.strength[p] / 65_535), 1));
    const filesAttribute = new InstancedBufferAttribute(ids, 4);
    filesAttribute.gpuType = IntType;
    geometry.setAttribute('aFiles', filesAttribute);
    geometry.instanceCount = pairs.length;
    return this.mesh(geometry, this.tunnel, Order.Tunnels);
  }

  setStreets(streets: Streets): void {
    if (streets.index.length === 0) return;
    const count = streets.ribbon.length / RIBBON_STRIDE;
    const line = new Float32Array(count * 4);
    const flow = new Float32Array(count * 4);
    for (let v = 0; v < count; v++) {
      const at = v * RIBBON_STRIDE;
      line.set(streets.ribbon.subarray(at, at + 4), v * 4);
      flow.set(streets.ribbon.subarray(at + 4, at + 8), v * 4);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(line, 4));
    geometry.setAttribute('aLine', new Float32BufferAttribute(line, 4));
    geometry.setAttribute('aFlow', new Float32BufferAttribute(flow, 4));
    const mask = new BufferAttribute(streets.masks, 4);
    mask.gpuType = IntType;
    geometry.setAttribute('aMask', mask);
    geometry.setIndex(new BufferAttribute(streets.index, 1));
    this.group.add(this.mesh(geometry, this.road, Order.Roads), this.mesh(geometry, this.roadBehind, Order.Roads));
  }

  private mesh(geometry: BufferGeometry, material: RawShaderMaterial, order: Order): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = order;
    return mesh;
  }

  /** Files linked to the selected one at a snapshot: importers, imports and hidden partners. */
  relatedAt(snapshot: number): number[] {
    const related = this.coupled.slice();
    for (const { file, mask } of this.partners) if ((mask[snapshot >> 5] >>> (snapshot & 31)) & 1) related.push(file);
    return related;
  }

  get hasTunnels(): boolean {
    return this.coupled.length > 0;
  }

  update(dt: number, moving: boolean): void {
    this.reach.value = moving ? this.reach.value + dt * GROW_SPEED : 1e6;
    if (moving) this.flow.value += dt * 0.55;
  }

  clear(): void {
    for (const mesh of this.group.children as Mesh[]) mesh.geometry.dispose();
    this.group.clear();
    this.partners = [];
    this.coupled = [];
  }

  dispose(): void {
    this.clear();
    this.tube.dispose();
    this.road.dispose();
    this.roadBehind.dispose();
    this.tunnel.dispose();
  }
}

function pack(partners: ReadonlyMap<number, Uint32Array>): RouteRequest['outgoing'] {
  const masks = new Uint32Array(partners.size * 4);
  [...partners.values()].forEach((mask, i) => masks.set(mask, i * 4));
  return { files: Uint32Array.from(partners.keys()), masks };
}

function tubeGeometry(): BufferGeometry {
  const position: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= TUBE_STEPS; i++) {
    for (let k = 0; k <= TUBE_SIDES; k++) {
      const a = (k / TUBE_SIDES) * 2 * Math.PI;
      position.push(i / TUBE_STEPS, Math.cos(a), Math.sin(a));
      if (i === 0 || k === 0) continue;
      const v = i * (TUBE_SIDES + 1) + k;
      const w = v - TUBE_SIDES - 1;
      index.push(w - 1, w, v - 1, w, v, v - 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setIndex(index);
  return geometry;
}
