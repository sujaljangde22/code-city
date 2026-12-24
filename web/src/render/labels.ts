import {
  CanvasTexture, CustomBlending, DynamicDrawUsage, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, LinearFilter, LinearMipmapLinearFilter,
  Mesh, OneFactor, OneMinusSrcAlphaFactor, Vector3, type PerspectiveCamera, type RawShaderMaterial,
} from 'three';
import type { CityLayout } from '../layout/treemap';
import { NONE, type City } from '../types';
import { damping } from './camera/pose';
import { QUAD } from './lamps';
import { createMaterial } from './material';
import { Order } from './order';
import fragment from './shaders/label.frag.glsl?raw';
import vertex from './shaders/label.vert.glsl?raw';
import type { Uniforms } from './uniforms';

const MAX_LABELS = 140;
const ATLAS_WIDTH = 2048;
const CELL = 76; // atlas pixels: three times the usual size on screen, for sharp lettering
const FONT = `600 42px "Barlow Condensed", "Arial Narrow", sans-serif`;
const TIDY_EVERY = 0.12; // seconds
const EMPTY_ANCHOR = 16; // metres above the street when no building stands
const SMALLEST = 62; // CSS pixels: a district seen smaller than its own sign needs none
const GAP = 6; // CSS pixels kept free between signs

/** Resolves once the signs' typeface can be drawn, or soon anyway: a sign in the wrong face beats a city that waits. */
export function loadSignFont(): Promise<unknown> {
  return Promise.race([document.fonts.load(FONT).catch(() => undefined), new Promise((resolve) => setTimeout(resolve, FONT_PATIENCE))]);
}
const FONT_PATIENCE = 1500; // ms

/** Name of a district: its path in the repository, shortened from the left. */
export function districtName(city: Pick<City, 'dirs' | 'strings' | 'meta'>, dir: number): string {
  const parts: string[] = [];
  for (let d = dir; d !== NONE && d !== 0; d = city.dirs.parent[d]) parts.unshift(city.strings[city.dirs.name[d]]);
  if (parts.length === 0) return `${city.meta.repo.name} (root)`;
  while (parts.length > 1 && parts.join('/').length > 26) parts.shift();
  const name = parts.join('/');
  return name.length > 30 ? `${name.slice(0, 29)}…` : name;
}

/** Enamel street signs over the districts, sized in pixels and never on top of each other. */
export class Labels {
  readonly mesh: Mesh;
  private readonly texture: CanvasTexture;
  private readonly count: number;
  private readonly district: Uint32Array;
  private readonly anchors: InstancedBufferAttribute;
  private readonly shapes: InstancedBufferAttribute;
  private readonly feet: InstancedBufferAttribute;
  private readonly wanted: Float32Array;
  /** Screen rectangles of the signs already placed this round: left, top, right, bottom. */
  private readonly placed: Float32Array;
  private readonly at = new Vector3();
  private readonly spot = new Vector3();
  private sinceTidy = Infinity;

  constructor(city: City, private readonly layout: CityLayout, private readonly tops: Float32Array, private readonly uniforms: Uniforms, private readonly blocked: (eye: Vector3, sign: Vector3) => boolean) {
    const order = Array.from(city.districts.dir.keys()).filter((k) => city.districts.fileCount[k] > 0);
    // Large districts first: they win when two signs want the same place.
    order.sort((a, b) => city.districts.fileCount[b] - city.districts.fileCount[a] || a - b);
    order.length = Math.min(order.length, MAX_LABELS);
    this.count = order.length;
    this.district = Uint32Array.from(order);
    this.wanted = new Float32Array(this.count);
    this.placed = new Float32Array(this.count * 4);

    const atlas = drawAtlas(order.map((k) => districtName(city, city.districts.dir[k])));
    this.texture = new CanvasTexture(atlas.canvas);
    this.texture.flipY = false;
    this.texture.premultiplyAlpha = true;
    this.texture.minFilter = LinearMipmapLinearFilter;
    this.texture.magFilter = LinearFilter;

    const anchors = new Float32Array(this.count * 3);
    const shapes = new Float32Array(this.count * 3);
    order.forEach((k, i) => {
      anchors.set([layout.districts[k * 4], 0, layout.districts[k * 4 + 1]], i * 3);
      shapes[i * 3] = atlas.aspects[i];
    });
    const geometry = new InstancedBufferGeometry();
    const corners = new Float32Array(48);
    for (let kind = 0; kind < 2; kind++) for (let v = 0; v < 6; v++) corners.set([QUAD[v * 3], QUAD[v * 3 + 1], 1 - kind, 0], (kind * 6 + v) * 4);
    geometry.setAttribute('position', new Float32BufferAttribute(corners, 4));
    this.anchors = new InstancedBufferAttribute(anchors, 3).setUsage(DynamicDrawUsage);
    this.shapes = new InstancedBufferAttribute(shapes, 3).setUsage(DynamicDrawUsage);
    this.feet = new InstancedBufferAttribute(new Float32Array(this.count), 1).setUsage(DynamicDrawUsage);
    geometry.setAttribute('aAnchor', this.anchors);
    geometry.setAttribute('aShape', this.shapes);
    geometry.setAttribute('aFoot', this.feet);
    geometry.setAttribute('aCell', new InstancedBufferAttribute(atlas.cells, 4));
    geometry.instanceCount = this.count;

    const material = createMaterial(uniforms, {
      vertex, fragment, uniforms: { uAtlas: { value: this.texture } },
      blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, depthWrite: false, depthTest: false, transparent: true,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.renderOrder = Order.Labels;
  }

  /** `strength` 0 hides all signs. On foot they hide behind buildings like anything else. */
  update(dt: number, camera: PerspectiveCamera, width: number, height: number, onFoot: boolean, strength: number): void {
    if (this.count === 0) return;
    (this.mesh.material as RawShaderMaterial).depthTest = onFoot;
    this.sinceTidy += dt;
    if (this.sinceTidy >= TIDY_EVERY) {
      this.sinceTidy = 0;
      this.raise();
      this.tidy(camera, width, height, onFoot);
    }
    const shapes = this.shapes.array as Float32Array;
    const k = damping(9, dt);
    let changed = false;
    for (let i = 0; i < this.count; i++) {
      const goal = Math.fround(this.wanted[i] * strength); // as stored, or it would never compare equal
      const now = shapes[i * 3 + 2];
      if (goal === now) continue;
      shapes[i * 3 + 2] = Math.abs(goal - now) < 0.003 ? goal : now + (goal - now) * k;
      changed = true;
    }
    if (changed) this.shapes.needsUpdate = true;
  }

  /** Signs ride on the skyline of their district as it is now. */
  private raise(): void {
    const S = this.uniforms.uSnapshots.value;
    const time = this.uniforms.uTime.value;
    const s0 = Math.min(S - 1, Math.floor(time));
    const s1 = Math.min(S - 1, s0 + 1);
    const anchors = this.anchors.array as Float32Array;
    const feet = this.feet.array as Float32Array;
    for (let i = 0; i < this.count; i++) {
      const k = this.district[i];
      const top = this.tops[k * S + s0] + (this.tops[k * S + s1] - this.tops[k * S + s0]) * (time - s0);
      anchors[i * 3 + 1] = EMPTY_ANCHOR + top;
      feet[i] = top * 0.9;
    }
    this.anchors.needsUpdate = true;
    this.feet.needsUpdate = true;
  }

  private tidy(camera: PerspectiveCamera, width: number, height: number, onFoot: boolean): void {
    const anchors = this.anchors.array as Float32Array;
    const shapes = this.shapes.array as Float32Array;
    const { districts } = this.layout;
    const dpr = this.uniforms.uResolution.value.y / height;
    let placed = 0;
    for (let i = 0; i < this.count; i++) {
      const { at } = this;
      const k = this.district[i];
      at.fromArray(anchors, i * 3);
      const distance = at.distanceTo(camera.position);
      const size = 2 * Math.sqrt(districts[k * 4 + 2] * districts[k * 4 + 3]);
      const pixels = (size / distance) * (height / (2 * Math.tan((camera.fov * Math.PI) / 360)));
      at.project(camera);
      // A district with nothing standing at this date keeps a faint sign, and only up close.
      const standing = anchors[i * 3 + 1] > EMPTY_ANCHOR;
      let show = at.z < 1 && Math.abs(at.x) < 1.1 && Math.abs(at.y) < 1.1 && pixels > (standing ? SMALLEST : SMALLEST * 2) ? 1 : 0;
      if (onFoot) show *= distance < 420 ? 1 : 0;
      const plate = Math.min(27, Math.max(17, 13 + pixels * 0.035));
      if (show > 0) {
        const x = (at.x * 0.5 + 0.5) * width;
        const y = (0.5 - at.y * 0.5) * height;
        const half = (plate * shapes[i * 3]) / 2 + GAP;
        const box = [x - half, y - plate - GAP, x + half, y + GAP] as const;
        for (let p = 0; p < placed && show > 0; p++) {
          const o = p * 4;
          if (box[0] < this.placed[o + 2] && box[2] > this.placed[o] && box[1] < this.placed[o + 3] && box[3] > this.placed[o + 1]) show = 0;
        }
        // On foot the depth test hides them. From above a sign over a tower that is not its own would be a lie.
        if (show > 0 && !onFoot && this.blocked(camera.position, this.spot.fromArray(anchors, i * 3))) show = 0;
        if (show > 0) this.placed.set(box, placed++ * 4);
        shapes[i * 3 + 1] = Math.round(plate * dpr);
      }
      this.wanted[i] = show * (standing ? 1 : 0.4) * Math.min(1, (pixels - SMALLEST) / 40);
    }
    this.shapes.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as RawShaderMaterial).dispose();
    this.texture.dispose();
  }
}

interface Atlas { canvas: HTMLCanvasElement; cells: Float32Array; aspects: Float32Array }

function drawAtlas(names: readonly string[]): Atlas {
  const canvas = document.createElement('canvas');
  canvas.width = ATLAS_WIDTH;
  const measure = canvas.getContext('2d')!;
  measure.font = FONT;
  const widths = names.map((name) => Math.min(ATLAS_WIDTH, Math.ceil(measure.measureText(name).width) + 52));
  const spots: [number, number][] = [];
  let x = 0;
  let y = 0;
  for (const width of widths) {
    if (x + width > ATLAS_WIDTH) {
      x = 0;
      y += CELL;
    }
    spots.push([x, y]);
    x += width;
  }
  canvas.height = 2 ** Math.ceil(Math.log2(y + CELL));
  const g = canvas.getContext('2d')!;
  g.font = FONT;
  g.textBaseline = 'middle';
  g.textAlign = 'center';
  const cells = new Float32Array(names.length * 4);
  names.forEach((name, i) => {
    const [px, py] = spots[i];
    const w = widths[i];
    g.fillStyle = '#0d4a4c';
    g.beginPath();
    g.roundRect(px + 4, py + 4, w - 8, CELL - 8, 9);
    g.fill();
    g.strokeStyle = '#d7e6de';
    g.lineWidth = 3;
    g.beginPath();
    g.roundRect(px + 9, py + 9, w - 18, CELL - 18, 6);
    g.stroke();
    g.fillStyle = '#ebf2ec';
    g.fillText(name, px + w / 2, py + CELL / 2 + 3, w - 40);
    // v runs down the canvas, and the quad's upper edge has the larger corner value.
    cells.set([px / canvas.width, (py + CELL) / canvas.height, (px + w) / canvas.width, py / canvas.height], i * 4);
  });
  return { canvas, cells, aspects: Float32Array.from(widths, (w) => w / CELL) };
}
