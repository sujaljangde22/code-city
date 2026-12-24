/**
 * Routes imports through the actual streets of the city.
 *
 * The city is rasterised once into a grid of walking costs. One Dijkstra flood from the selected building then
 * reaches every partner, and because the routes form a shortest-path tree, shared stretches are stored once, wider.
 * Every stretch carries a bit per snapshot saying whether any import on it exists then, so time stays a uniform.
 */
import type { CityLayout } from './treemap';

const COST = { street: 10, kerb: 15, district: 26, folder: 30, lot: 60, building: 400 } as const;
const MAX_CELLS = 500_000;
const MIN_CELL = 2.5;
const MARGIN = 14;
const DIAGONAL = 1.41;
const BUCKETS = 1024; // more than the dearest single step: building x diagonal
const UNREACHED = 0xffffffff;
const LEAD_IN = 14; // metres a branch runs along its parent street before it turns off, so the turn can be rounded

/** `masks` holds four u32 per file: bit s is set when the import exists in snapshot s. */
export interface Partners { files: Uint32Array; masks: Uint32Array }
export interface RouteRequest { file: number; outgoing: Partners; incoming: Partners }

/** Ribbon triangles. `ribbon` is x, z, normal x, normal z, metres from the selected file, side, half width, incoming (0/1). */
export interface Streets { file: number; ribbon: Float32Array; masks: Uint32Array; index: Uint32Array }
export const RIBBON_STRIDE = 8;

type Point = [number, number];

export class StreetMap {
  readonly cell: number;
  readonly columns: number;
  readonly rows: number;
  private readonly x0: number;
  private readonly z0: number;
  private readonly cost: Uint16Array;
  private readonly dist: Uint32Array;
  private readonly from: Int32Array;

  constructor(private readonly layout: CityLayout) {
    const width = layout.width + 2 * MARGIN;
    const depth = layout.depth + 2 * MARGIN;
    this.cell = Math.max(MIN_CELL, Math.sqrt((width * depth) / MAX_CELLS));
    this.columns = Math.ceil(width / this.cell);
    this.rows = Math.ceil(depth / this.cell);
    this.x0 = -width / 2;
    this.z0 = -depth / 2;
    this.cost = new Uint16Array(this.columns * this.rows).fill(COST.street);
    this.dist = new Uint32Array(this.cost.length);
    this.from = new Int32Array(this.cost.length);
    this.paint(layout.districts, COST.kerb, 3.5);
    this.paint(layout.districts, COST.district, 0);
    this.paint(layout.folders, COST.folder, 0);
    this.paint(layout.lots, COST.lot, 0);
    this.paint(layout.buildings, COST.building, 0);
  }

  route({ file, outgoing, incoming }: RouteRequest): Streets {
    const wanted = new Set<number>([...outgoing.files, ...incoming.files]);
    wanted.delete(file);
    this.flood(file, wanted);
    const out = { ribbon: [] as number[], masks: [] as number[], index: [] as number[] };
    this.trace(outgoing, file, 0, out);
    this.trace(incoming, file, 1, out);
    return { file, ribbon: Float32Array.from(out.ribbon), masks: Uint32Array.from(out.masks), index: Uint32Array.from(out.index) };
  }

  private clampColumn = (x: number): number => Math.min(this.columns - 1, Math.max(0, Math.floor((x - this.x0) / this.cell)));
  private clampRow = (z: number): number => Math.min(this.rows - 1, Math.max(0, Math.floor((z - this.z0) / this.cell)));
  private center = (cell: number): Point => [
    this.x0 + ((cell % this.columns) + 0.5) * this.cell,
    this.z0 + (Math.floor(cell / this.columns) + 0.5) * this.cell,
  ];

  /** Cells whose centre lies in the rectangle, or the one under its middle when it is too small to hold any. */
  private paint(rects: Float32Array, cost: number, grow: number): void {
    for (let i = 0; i < rects.length; i += 4) {
      const hw = rects[i + 2] + grow;
      const hd = rects[i + 3] + grow;
      if (rects[i + 2] <= 0) continue;
      const c0 = Math.max(0, Math.ceil((rects[i] - hw - this.x0) / this.cell - 0.5));
      const c1 = Math.min(this.columns - 1, Math.floor((rects[i] + hw - this.x0) / this.cell - 0.5));
      const r0 = Math.max(0, Math.ceil((rects[i + 1] - hd - this.z0) / this.cell - 0.5));
      const r1 = Math.min(this.rows - 1, Math.floor((rects[i + 1] + hd - this.z0) / this.cell - 0.5));
      for (let r = r0; r <= r1; r++) this.cost.fill(cost, r * this.columns + c0, r * this.columns + c1 + 1);
    }
  }

  /** The ring of cells just outside a building's walls: where a route may start or end. */
  private doorsteps(file: number): number[] {
    const b = this.layout.buildings;
    const c0 = this.clampColumn(b[file * 4] - b[file * 4 + 2] - this.cell);
    const c1 = this.clampColumn(b[file * 4] + b[file * 4 + 2] + this.cell);
    const r0 = this.clampRow(b[file * 4 + 1] - b[file * 4 + 3] - this.cell);
    const r1 = this.clampRow(b[file * 4 + 1] + b[file * 4 + 3] + this.cell);
    const ring: number[] = [];
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) if (r === r0 || r === r1 || c === c0 || c === c1) ring.push(r * this.columns + c);
    }
    return ring;
  }

  /** Dijkstra with a circular array of buckets (Dial): costs are small integers. Stops when every target is settled. */
  private flood(file: number, targets: ReadonlySet<number>): void {
    const { cost, dist, from, columns, rows } = this;
    dist.fill(UNREACHED);
    const buckets: number[][] = Array.from({ length: BUCKETS }, () => []);
    let queued = 0;
    for (const cell of this.doorsteps(file)) {
      dist[cell] = 0;
      from[cell] = -1;
      buckets[0].push(cell);
      queued++;
    }
    const waiting = new Map<number, number[]>();
    for (const target of targets) {
      for (const cell of this.doorsteps(target)) {
        const list = waiting.get(cell);
        if (list) list.push(target);
        else waiting.set(cell, [target]);
      }
    }
    const open = new Set(targets);
    for (let d = 0; queued > 0 && open.size > 0; d++) {
      const bucket = buckets[d % BUCKETS];
      for (let cell = bucket.pop(); cell !== undefined; cell = bucket.pop()) {
        queued--;
        if (dist[cell] !== d) continue;
        for (const target of waiting.get(cell) ?? []) open.delete(target);
        const c = cell % columns;
        const r = (cell - c) / columns;
        for (let dr = -1; dr <= 1; dr++) {
          const nr = r + dr;
          if (nr < 0 || nr >= rows) continue;
          for (let dc = -1; dc <= 1; dc++) {
            const nc = c + dc;
            if ((dr === 0 && dc === 0) || nc < 0 || nc >= columns) continue;
            const next = nr * columns + nc;
            const step = dr !== 0 && dc !== 0 ? Math.round(cost[next] * DIAGONAL) : cost[next];
            if (d + step < dist[next]) {
              dist[next] = d + step;
              from[next] = cell;
              buckets[(d + step) % BUCKETS].push(next);
              queued++;
            }
          }
        }
      }
    }
  }

  private trace(partners: Partners, source: number, incoming: 0 | 1, out: { ribbon: number[]; masks: number[]; index: number[] }): void {
    const masks = new Map<number, Uint32Array>();
    const uses = new Map<number, number>();
    const branches = new Map<number, number>();
    const ends = new Set<number>();
    partners.files.forEach((file, i) => {
      if (file === source) return;
      let end = -1;
      for (const cell of this.doorsteps(file)) if (this.dist[cell] !== UNREACHED && (end < 0 || this.dist[cell] < this.dist[end])) end = cell;
      if (end < 0) return;
      ends.add(end);
      for (let cell = end; cell >= 0; cell = this.from[cell]) {
        let mask = masks.get(cell);
        if (!mask) {
          masks.set(cell, (mask = new Uint32Array(4)));
          const parent = this.from[cell];
          if (parent >= 0) branches.set(parent, (branches.get(parent) ?? 0) + 1);
        }
        for (let w = 0; w < 4; w++) mask[w] |= partners.masks[i * 4 + w];
        uses.set(cell, (uses.get(cell) ?? 0) + 1);
      }
    });

    const isNode = (cell: number): boolean => this.from[cell] < 0 || ends.has(cell) || branches.get(cell) !== 1;
    const nodes = [...masks.keys()].filter((cell) => this.from[cell] >= 0 && isNode(cell)).sort((a, b) => this.dist[a] - this.dist[b] || a - b);
    const metres = new Map<number, number>();
    for (const node of nodes) {
      const chain = [node];
      while (chain.length === 1 || !isNode(chain[chain.length - 1])) chain.push(this.from[chain[chain.length - 1]]);
      chain.reverse();
      let start = metres.get(chain[0]) ?? 0;
      for (let lead = 0; lead < LEAD_IN && this.from[chain[0]] >= 0;) {
        const step = this.stepLength(chain[0], this.from[chain[0]]);
        chain.unshift(this.from[chain[0]]);
        lead += step;
        start -= step;
      }
      const line = roundCorners(this.straighten(chain).map(this.center), 6);
      const width = Math.min(1.7, 0.65 + 0.24 * Math.log2(uses.get(node)!));
      metres.set(node, start + ribbon(line, start, width, incoming, masks.get(node)!, out));
    }
  }

  private stepLength(a: number, b: number): number {
    const straight = a % this.columns === b % this.columns || Math.abs(a - b) === 1;
    return straight ? this.cell : this.cell * DIAGONAL;
  }

  /** Drop grid staircases wherever the straight line is no dearer than the route it replaces. */
  private straighten(chain: number[]): number[] {
    const kept = [chain[0]];
    let i = 0;
    while (i < chain.length - 1) {
      let next = i + 1;
      for (let step = 2; i + step < chain.length; step *= 2) {
        if (!this.isCheaper(chain[i], chain[i + step])) break;
        next = i + step;
      }
      while (next + 1 < chain.length && this.isCheaper(chain[i], chain[next + 1])) next++;
      kept.push(chain[next]);
      i = next;
    }
    return kept;
  }

  private isCheaper(a: number, b: number): boolean {
    const c0 = a % this.columns;
    const r0 = Math.floor(a / this.columns);
    const dc = (b % this.columns) - c0;
    const dr = Math.floor(b / this.columns) - r0;
    const steps = Math.max(Math.abs(dc), Math.abs(dr));
    const length = Math.hypot(dc, dr) / steps;
    let cost = 0;
    for (let s = 1; s <= steps; s++) {
      cost += this.cost[Math.round(r0 + (dr * s) / steps) * this.columns + Math.round(c0 + (dc * s) / steps)] * length;
    }
    return cost <= (this.dist[b] - this.dist[a]) * 1.03 + 6;
  }
}

/** Replace each corner by a quadratic curve that starts at most `radius` before it. */
export function roundCorners(line: Point[], radius: number): Point[] {
  const out: Point[] = [line[0]];
  for (let i = 1; i + 1 < line.length; i++) {
    const [p, q, r] = [line[i - 1], line[i], line[i + 1]];
    const before = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const after = Math.hypot(r[0] - q[0], r[1] - q[1]);
    const a = Math.min(radius, before / 2) / before;
    const b = Math.min(radius, after / 2) / after;
    const s: Point = [q[0] + (p[0] - q[0]) * a, q[1] + (p[1] - q[1]) * a];
    const e: Point = [q[0] + (r[0] - q[0]) * b, q[1] + (r[1] - q[1]) * b];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      out.push([
        (1 - t) ** 2 * s[0] + 2 * t * (1 - t) * q[0] + t * t * e[0],
        (1 - t) ** 2 * s[1] + 2 * t * (1 - t) * q[1] + t * t * e[1],
      ]);
    }
  }
  out.push(line[line.length - 1]);
  return out;
}

/** Append one mitred ribbon and return its length. */
function ribbon(
  line: Point[], start: number, halfWidth: number, incoming: 0 | 1, mask: Uint32Array,
  out: { ribbon: number[]; masks: number[]; index: number[] },
): number {
  let along = start;
  const first = out.ribbon.length / RIBBON_STRIDE;
  line.forEach((p, i) => {
    const prev = line[Math.max(0, i - 1)];
    const next = line[Math.min(line.length - 1, i + 1)];
    if (i > 0) along += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    const dx = next[0] - prev[0];
    const dz = next[1] - prev[1];
    const length = Math.hypot(dx, dz) || 1;
    for (const side of [-1, 1]) {
      out.ribbon.push(p[0], p[1], -dz / length, dx / length, along, side, halfWidth, incoming);
      out.masks.push(...mask);
    }
    if (i > 0) {
      const v = first + i * 2;
      out.index.push(v - 2, v - 1, v, v, v - 1, v + 1);
    }
  });
  return along - start;
}
