import { DataTexture, FloatType, Group, NearestFilter, RedFormat, Vector3, type Mesh, type Object3D, type PerspectiveCamera, type WebGLRenderer } from 'three';
import type { BuiltCity, BuiltDistrict } from '../data/cityWorker';
import { SpatialGrid } from '../layout/spatial';
import type { RouteRequest, Streets } from '../layout/streets';
import type { CityLayout } from '../layout/treemap';
import type { City } from '../types';
import { Buildings } from './buildings';
import type { Shot } from './camera/rig';
import type { WalkWorld } from './camera/walk';
import { damping } from './camera/pose';
import { Fires } from './fires';
import { Flyover, planFlyover } from './flyover';
import { Ground } from './ground';
import { Labels } from './labels';
import { Lamps } from './lamps';
import { Links } from './links';
import { TopDownMap } from './topdown';
import type { Uniforms } from './uniforms';

const HIDDEN = 1e9;
const RISE_SECONDS = 2.1; // see revealed() in state.glsl
const MAP_MARGIN = 60;
const MAX_MAP = 2048;

export interface FrameInfo {
  dt: number;
  camera: PerspectiveCamera;
  /** Canvas size in CSS pixels. */
  width: number;
  height: number;
  onFoot: boolean;
  flying: boolean;
  /** The visitor prefers no motion. */
  still: boolean;
}

/** One city on the GPU: every mesh, texture and lookup that is thrown away together when the city changes. */
export class CityScene {
  readonly group = new Group();
  readonly layout: CityLayout;
  readonly tallest: number;
  readonly buildInfo: { timings: BuiltCity['timings']; textureBytes: number };
  selected: number | null = null;
  private readonly buildings: Buildings;
  private readonly ground: Ground;
  private readonly lamps: Lamps;
  private readonly fires: Fires;
  private readonly links: Links;
  private readonly labels: Labels;
  private readonly tops: Float32Array;
  private readonly flames: BuiltCity['fires'];
  private readonly grid: SpatialGrid;
  private readonly lampMap: TopDownMap;
  private readonly fireMap: TopDownMap;
  private readonly reveal: DataTexture;
  private readonly revealData: Float32Array;
  private lastRise = 0;
  private markedAt = -1;
  private mapsStale = true;

  /** Nothing shared changes until `show`, so the city before this one can stay on screen while shaders compile. */
  constructor(readonly city: City, built: BuiltCity, private readonly uniforms: Uniforms) {
    this.layout = built.layout;
    this.buildInfo = { timings: built.timings, textureBytes: built.table.byteLength };
    const K = city.districts.dir.length;
    this.revealData = new Float32Array(Math.max(1, K)).fill(HIDDEN);
    this.reveal = new DataTexture(this.revealData, this.revealData.length, 1, RedFormat, FloatType);
    this.reveal.minFilter = this.reveal.magFilter = NearestFilter;

    this.buildings = new Buildings(city, built, uniforms);
    this.ground = new Ground(city, built.layout, uniforms);
    this.lamps = new Lamps(built.lamps, uniforms);
    this.fires = new Fires(city, built, uniforms);
    this.links = new Links(city, built.layout, uniforms);
    this.tops = built.districtTops;
    this.labels = new Labels(city, built.layout, this.tops, uniforms);
    this.flames = built.fires;
    this.grid = new SpatialGrid(built.layout.buildings, built.layout.width, built.layout.depth);
    let tallest = 0;
    for (const texel of built.table) tallest = Math.max(tallest, texel & 0xffff);
    this.tallest = Math.max(30, tallest / 100);

    const { width, depth } = built.layout;
    const w = width + 2 * MAP_MARGIN;
    const d = depth + 2 * MAP_MARGIN;
    const scale = Math.min(1, MAX_MAP / Math.max(w, d));
    this.lampMap = new TopDownMap(Math.ceil(w * scale), Math.ceil(d * scale));
    this.lampMap.setMesh(this.lamps.pools);
    this.fireMap = new TopDownMap(Math.ceil((w * scale) / 4), Math.ceil((d * scale) / 4));
    this.fireMap.setMesh(this.fires.glow);

    this.group.add(this.buildings.mesh, ...this.ground.meshes, this.lamps.posts, this.lamps.glows, ...this.fires.meshes, this.links.group, this.labels.mesh);
  }

  /**
   * Point the shared uniforms at this city and let it rise. `revealed` are start times taken over from the partial
   * version of the same city, so nothing rises twice.
   */
  show(clock: number, instant: boolean, revealed: Float32Array | null): void {
    const { uniforms } = this;
    if (revealed) this.revealData.set(revealed);
    if (!this.city.partial) this.raiseAll(clock, instant);
    this.reveal.needsUpdate = true;
    this.buildings.claimUniforms();
    const w = this.layout.width + 2 * MAP_MARGIN;
    const d = this.layout.depth + 2 * MAP_MARGIN;
    uniforms.uMapRect.value.set(-w / 2, -d / 2, 1 / w, 1 / d);
    uniforms.uReveal.value = this.reveal;
    uniforms.uLampMap.value = this.lampMap.texture;
    uniforms.uFireMap.value = this.fireMap.texture;
    // Haze scales with the city, so a village and a metropolis both fade into their horizon.
    const reach = Math.hypot(this.layout.width, this.layout.depth);
    uniforms.uFogDensity.value = 1.25 / (reach + 420);
    uniforms.uFogFalloff.value = 1 / (55 + reach * 0.05);
  }

  get pickMesh(): Mesh {
    return this.buildings.pickMesh;
  }

  get depthMesh(): Mesh {
    return this.buildings.depthMesh;
  }

  get mirrored(): Mesh[] {
    return [this.buildings.mesh, this.lamps.glows, ...this.fires.meshes];
  }

  /** Every mesh a pass may draw, and one for each material that has nothing to draw yet. */
  get everything(): Object3D[] {
    const meshes = [this.group, this.pickMesh, this.depthMesh, this.lamps.pools, ...this.links.swatches];
    return this.fires.glow ? [...meshes, this.fires.glow] : meshes;
  }

  isSameCity(other: City): boolean {
    const { city } = this;
    return city.fileCount === other.fileCount && city.districts.dir.length === other.districts.dir.length
      && city.meta.repo.owner === other.meta.repo.owner && city.meta.repo.name === other.meta.repo.name;
  }

  revealTimes(): Float32Array {
    return this.revealData.slice();
  }

  /** Districts rise one after another from the middle of the city outwards. */
  private raiseAll(clock: number, instant: boolean): void {
    const { districts, width, depth } = this.layout;
    const reach = Math.hypot(width, depth) / 2 || 1;
    for (let k = 0; k < this.revealData.length; k++) {
      if (this.revealData[k] !== HIDDEN) continue;
      const delay = (Math.hypot(districts[k * 4] ?? 0, districts[k * 4 + 1] ?? 0) / reach) * 1.1;
      this.raise(k, instant ? clock - 10 : clock + delay);
    }
  }

  private raise(district: number, at: number): void {
    this.revealData[district] = at;
    this.lastRise = Math.max(this.lastRise, at);
    this.reveal.needsUpdate = true;
  }

  isRising(clock: number): boolean {
    return clock < this.lastRise + RISE_SECONDS;
  }

  addDistrict(district: number, built: BuiltDistrict, clock: number, instant: boolean): void {
    if (built.firstFile + built.rows > this.city.fileCount || district >= this.revealData.length) throw new Error('district chunk does not fit this city');
    this.buildings.addDistrict(built);
    this.tops.set(built.tops, district * this.city.snapshotCount);
    if (this.revealData[district] === HIDDEN) this.raise(district, instant ? clock - 10 : clock);
  }

  walkWorld(time: () => number): WalkWorld {
    const { buildings, width, depth } = this.layout;
    return {
      rects: buildings,
      grid: this.grid,
      width,
      depth,
      districts: this.layout.districts,
      stands: (file) => this.buildings.heightAt(file, time()) > 0.4,
    };
  }

  /** Mark a file and its partners. Returns the roads to route, or null when nothing is selected. */
  select(file: number | null, time: number): RouteRequest | null {
    this.selected = file;
    if (file === null) {
      this.buildings.setRoles(null, []);
      return null;
    }
    const request = this.links.select(file);
    this.markedAt = -1;
    this.timeChanged(time);
    return request;
  }

  setStreets(streets: Streets): void {
    this.links.setStreets(streets);
  }

  /** Partners change with time, but only from one whole snapshot to the next. */
  timeChanged(time: number): void {
    const snapshot = Math.round(time);
    if (this.selected === null || snapshot === this.markedAt) return;
    this.markedAt = snapshot;
    this.buildings.setRoles(this.selected, this.links.relatedAt(snapshot));
  }

  focusOf(file: number, time: number): { target: Vector3; distance: number } {
    const { buildings } = this.layout;
    const height = this.buildings.heightAt(file, time);
    const size = Math.max(buildings[file * 4 + 2], buildings[file * 4 + 3], height * 0.5);
    return { target: new Vector3(buildings[file * 4], height * 0.45, buildings[file * 4 + 1]), distance: 90 + size * 3.4 };
  }

  flyover(time: number): Shot {
    const s = Math.round(time);
    const S = this.city.snapshotCount;
    const { files, intensity } = this.flames;
    const burning = [...files.keys()].filter((i) => intensity[i * S + s] > 0).sort((a, b) => intensity[b * S + s] - intensity[a * S + s]);
    return new Flyover(planFlyover({
      layout: this.layout,
      grid: this.grid,
      height: (file) => this.buildings.heightAt(file, time),
      burning: burning.map((i) => files[i]),
    }));
  }

  /** Runs every frame: only a few uniforms and, a few times a second, the signs. */
  update(frame: FrameInfo): void {
    const { uniforms } = this;
    const { dt } = frame;
    const k = frame.still ? 1 : damping(6, dt);
    const focus = this.selected === null ? 0 : 1;
    const glass = focus === 1 && this.links.hasTunnels ? 1 : 0;
    uniforms.uFocus.value += (focus - uniforms.uFocus.value) * k;
    uniforms.uGlass.value += (glass - uniforms.uGlass.value) * k;
    if (glass === 0 && uniforms.uGlass.value < 0.004) uniforms.uGlass.value = 0;
    // Keep the old links until they have faded out.
    if (focus === 0 && uniforms.uFocus.value < 0.01 && this.links.group.children.length > 0) this.links.clear();
    this.links.update(dt, !frame.still);
    this.labels.update(dt, frame.camera, frame.width, frame.height, frame.onFoot, frame.flying ? 0 : 1 - 0.75 * uniforms.uFocus.value);
  }

  renderMaps(renderer: WebGLRenderer): void {
    if (this.fires.glow || this.mapsStale) this.fireMap.render(renderer);
    if (this.mapsStale) this.lampMap.render(renderer);
    this.mapsStale = false;
  }

  contextRestored(): void {
    this.buildings.contextRestored();
    this.mapsStale = true;
  }

  dispose(): void {
    this.group.clear();
    this.buildings.dispose();
    this.ground.dispose();
    this.lamps.dispose();
    this.fires.dispose();
    this.links.dispose();
    this.labels.dispose();
    this.lampMap.dispose();
    this.fireMap.dispose();
    this.reveal.dispose();
  }
}
