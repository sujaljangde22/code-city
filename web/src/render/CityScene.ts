import { DataTexture, FloatType, Group, NearestFilter, RedFormat, Vector3, type Mesh, type Object3D, type PerspectiveCamera, type WebGLRenderer } from 'three';
import type { BuiltCity, BuiltDistrict } from '../data/cityWorker';
import { blockers, type Point } from '../layout/sight';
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
import { Life } from './life';
import { Links } from './links';
import { TopDownMap } from './topdown';
import type { Uniforms } from './uniforms';
import { Veils } from './veils';

const HIDDEN = 1e9;
const RISE_SECONDS = 2.1; // see revealed() in state.glsl
const VEIL_EVERY = 0.12; // seconds
const VEIL_WITHIN = 1700; // metres: from further away the selected building is a few pixels, whatever stands before it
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
  /** Nothing moves by itself. */
  still: boolean;
}

/** One city on the GPU: every mesh, texture and lookup that is thrown away together when the city changes. */
export class CityScene {
  readonly group = new Group();
  readonly layout: CityLayout;
  readonly tallest: number;
  /** x, y, z of every roof at its highest. */
  readonly skyline: Float32Array;
  readonly buildInfo: { timings: BuiltCity['timings']; textureBytes: number };
  selected: number | null = null;
  private readonly buildings: Buildings;
  private readonly ground: Ground;
  private readonly lamps: Lamps;
  private readonly fires: Fires;
  private readonly life: Life;
  private readonly links: Links;
  private readonly labels: Labels;
  private readonly veils: Veils;
  private readonly tops: Float32Array;
  private readonly prone: Uint32Array;
  private readonly grid: SpatialGrid;
  private readonly lampMap: TopDownMap;
  private readonly fireMap: TopDownMap;
  private readonly reveal: DataTexture;
  private readonly revealData: Float32Array;
  private lastRise = 0;
  private markedAt = -1;
  private related: ReadonlySet<number> = new Set();
  private sinceVeils = Infinity;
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
    this.lamps = new Lamps(built.lamps, built.layout, uniforms);
    this.fires = new Fires(city, built, uniforms);
    this.life = new Life(built, uniforms);
    this.links = new Links(city, built.layout, uniforms);
    this.tops = built.districtTops;
    this.veils = new Veils(this.buildings);
    this.labels = new Labels(city, built.layout, this.tops, uniforms, (eye, sign) => blockers(this.grid, this.heightNow, this.tallest, eye, sign, 0, 1).size > 0);
    this.prone = built.fires;
    this.grid = new SpatialGrid(built.layout.buildings, built.layout.width, built.layout.depth);
    this.tallest = built.peaks.reduce((a, b) => Math.max(a, b), 30);
    this.skyline = new Float32Array(city.fileCount * 3);
    built.peaks.forEach((peak, i) => this.skyline.set([built.layout.buildings[i * 4], peak, built.layout.buildings[i * 4 + 1]], i * 3));

    const { width, depth } = built.layout;
    const w = width + 2 * MAP_MARGIN;
    const d = depth + 2 * MAP_MARGIN;
    const scale = Math.min(1, MAX_MAP / Math.max(w, d));
    this.lampMap = new TopDownMap(Math.ceil(w * scale), Math.ceil(d * scale));
    this.lampMap.setMesh(this.lamps.pools);
    this.fireMap = new TopDownMap(Math.ceil((w * scale) / 4), Math.ceil((d * scale) / 4));
    this.fireMap.setMesh(this.fires.glow);

    this.group.add(
      ...this.buildings.meshes, ...this.life.meshes, ...this.ground.meshes, ...this.lamps.posts, this.lamps.glows, ...this.fires.meshes, this.links.group,
      this.veils.mesh, this.labels.mesh,
    );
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
    uniforms.uFogDensity.value = 0.25 / (reach + 420);
    uniforms.uFogFalloff.value = 1 / (55 + reach * 0.05);
  }

  get pickMeshes(): readonly Mesh[] {
    return this.buildings.pickMeshes;
  }

  get depthMeshes(): readonly Mesh[] {
    return [...this.buildings.depthMeshes, ...this.life.shades];
  }

  /** Leave out detail that is too far away for an eye, or for the light (null). Call before every pass that has a new one. */
  face(eye: Vector3 | null, bare: boolean): void {
    this.buildings.face(eye, bare);
    this.life.face(eye, bare);
  }

  get mirrored(): Mesh[] {
    return [...this.buildings.meshes, ...this.life.trees, this.lamps.glows, ...this.fires.meshes];
  }

  /** Every mesh a pass may draw, and one for each material that has nothing to draw yet. */
  get everything(): Object3D[] {
    const meshes = [
      this.group, ...this.pickMeshes.slice(0, 1), ...this.buildings.depthMeshes.slice(0, 1), ...this.life.shades.slice(0, 1), this.lamps.pools, ...this.links.swatches,
    ];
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

  /** The clock is about to stop: let whatever is still rising stand. */
  finishRising(clock: number): void {
    if (!this.isRising(clock)) return;
    this.revealData.forEach((at, k) => at !== HIDDEN && (this.revealData[k] = clock - 10));
    this.lastRise = 0;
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
    this.related = new Set(this.links.relatedAt(snapshot));
    this.buildings.setRoles(this.selected, this.related);
    this.sinceVeils = Infinity;
  }

  private readonly heightNow = (file: number): number => this.buildings.heightAt(file, this.uniforms.uTime.value);

  /** Buildings between an eye and the upper part of a file's building. */
  private inFrontOf(file: number, eye: Point): Set<number> {
    const { buildings } = this.layout;
    const o = file * 4;
    const half = Math.max(buildings[o + 2], buildings[o + 3]);
    const point = { x: buildings[o], y: this.heightNow(file) * 0.3, z: buildings[o + 1] };
    return blockers(this.grid, this.heightNow, this.tallest, eye, point, half + 1, half * 0.8);
  }

  private veil(eye: Vector3, onFoot: boolean): void {
    const { selected } = this;
    if (selected === null || onFoot || Math.hypot(eye.x - this.layout.buildings[selected * 4], eye.z - this.layout.buildings[selected * 4 + 1]) > VEIL_WITHIN) {
      this.veils.want(new Set());
      return;
    }
    const files = this.inFrontOf(selected, eye);
    files.delete(selected);
    for (const file of this.related) files.delete(file);
    this.veils.want(files);
  }

  /** From which side a file is seen best: the fewest buildings in front of it, and not far from where the eye is now. */
  private clearYaw(file: number, target: Vector3, distance: number, from: { yaw: number; pitch: number }): number {
    let best = from.yaw;
    let least = Infinity;
    for (let turn = 0; turn <= Math.PI; turn += Math.PI / 8) {
      for (const yaw of turn === 0 ? [from.yaw] : [from.yaw - turn, from.yaw + turn]) {
        const flat = Math.cos(from.pitch) * distance;
        const eye = { x: target.x + Math.sin(yaw) * flat, y: target.y + Math.sin(from.pitch) * distance, z: target.z + Math.cos(yaw) * flat };
        const cost = this.inFrontOf(file, eye).size + turn * 1.5;
        if (cost < least) [best, least] = [yaw, cost];
      }
    }
    return best;
  }

  focusOf(file: number, time: number, from: { yaw: number; pitch: number }): { target: Vector3; distance: number; yaw: number } {
    const { buildings } = this.layout;
    const height = this.buildings.heightAt(file, time);
    const size = Math.max(buildings[file * 4 + 2], buildings[file * 4 + 3], height * 0.5);
    const target = new Vector3(buildings[file * 4], height * 0.45, buildings[file * 4 + 1]);
    const distance = 200 + size * 4.6;
    return { target, distance, yaw: this.clearYaw(file, target, distance, from) };
  }

  flyover(time: number): Shot {
    const s = Math.round(time);
    const heat = (file: number): number => this.buildings.heatAt(file, s);
    return new Flyover(planFlyover({
      layout: this.layout,
      grid: this.grid,
      height: (file) => this.buildings.heightAt(file, time),
      burning: [...this.prone].filter((file) => heat(file) > 0).sort((a, b) => heat(b) - heat(a)),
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
    this.lamps.approach(frame.camera.position);
    this.sinceVeils += dt;
    if (this.sinceVeils >= VEIL_EVERY || frame.still) {
      this.sinceVeils = 0;
      this.veil(frame.camera.position, frame.onFoot || frame.flying);
    }
    this.veils.update(dt, frame.camera.position, frame.still);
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
    this.life.dispose();
    this.ground.dispose();
    this.lamps.dispose();
    this.fires.dispose();
    this.links.dispose();
    this.labels.dispose();
    this.veils.dispose();
    this.lampMap.dispose();
    this.fireMap.dispose();
    this.reveal.dispose();
  }
}
