/**
 * City layout: a squarified treemap (Bruls, Huizing, van Wijk) nested along the directory tree.
 *
 * It is a pure function of the directory tree and each file's largest size ever, so nothing moves when time does
 * and every client computes the same city. Weights are rounded before sorting so that the last bit of a
 * browser's `Math.pow` cannot reorder plots and break a shared camera link.
 */
import { NONE, type City } from '../types';
import { footprintArea } from './scale';

/** Half-widths, in metres, of the open space left inside a cell's edge. Neighbours add up. */
const PAD = {
  borough: 5, // plus the district's own: avenues between top-level groups are about 26 m
  district: 8, // streets between districts are 16 m
  folder: 2.2, // alleys between folders are about 7 m, wall to wall
  file: 1.5, // neighbours in one folder stand 3 m apart: enough to walk through
} as const;
const LOT_INSET = 0.5;
const CITY_ASPECT = 1.35;
/** Paddings are estimated before the cell's shape is known; this covers cells up to about 2.5 : 1. */
const PERIMETER_ALLOWANCE = 2.2;

export type LayoutInput = Pick<City, 'dirs' | 'districts' | 'files' | 'fileCount'>;

/** Rectangles are packed as centre x, centre z, half width, half depth. */
export interface CityLayout {
  width: number;
  depth: number;
  buildings: Float32Array;
  lots: Float32Array;
  districts: Float32Array;
  /** Folders inside districts, parents before children. */
  folders: Float32Array;
  folderDepth: Uint8Array;
}

interface Cell {
  kind: keyof typeof PAD;
  /** File, district or directory index, by kind. */
  id: number;
  weight: number;
  children: Cell[];
}

interface Rect { x0: number; z0: number; x1: number; z1: number }

const cell = (kind: Cell['kind'], id: number): Cell => ({ kind, id, weight: 0, children: [] });

/** The folders and files of one district, below the district's own directory. */
function districtCell(input: LayoutInput, k: number): Cell {
  const { dirs, districts, files } = input;
  const root = cell('district', k);
  const folders = new Map<number, Cell>([[districts.dir[k], root]]);
  const folderOf = (dir: number): Cell => {
    if (dir === NONE) return root;
    const known = folders.get(dir);
    if (known) return known;
    const parent = folderOf(dirs.parent[dir]);
    // The path reached the repository root without meeting the district's directory: file it under the district.
    if (dirs.parent[dir] === NONE) return root;
    const folder = cell('folder', dir);
    folders.set(dir, folder);
    parent.children.push(folder);
    return folder;
  };
  const first = districts.firstFile[k];
  for (let i = first; i < first + districts.fileCount[k]; i++) folderOf(files.dir[i]).children.push(cell('file', i));
  return root;
}

/** Districts grouped by the directories above them, so that `src/a` and `src/b` stay neighbours. */
function cityCell(input: LayoutInput): Cell {
  const { dirs, districts } = input;
  const root = cell('borough', 0);
  const boroughs = new Map<number, Cell>([[0, root]]);
  const boroughOf = (dir: number): Cell => {
    const known = boroughs.get(dir);
    if (known) return known;
    const borough = cell('borough', dir);
    boroughs.set(dir, borough);
    boroughOf(dirs.parent[dir]).children.push(borough);
    return borough;
  };
  for (let k = 0; k < districts.dir.length; k++) {
    if (districts.fileCount[k] > 0) boroughOf(districts.dir[k]).children.push(districtCell(input, k));
  }
  return root;
}

/** Drop levels that group nothing, then weigh each cell by the ground it needs including its open space. */
function weigh(node: Cell, maxBytes: Uint32Array): void {
  if (node.kind === 'file') {
    node.weight = roundWeight((Math.sqrt(footprintArea(maxBytes[node.id])) + 2 * PAD.file) ** 2);
    return;
  }
  for (let i = 0; i < node.children.length; i++) {
    let child = node.children[i];
    while (child.children.length === 1 && (child.kind === 'folder' || child.kind === 'borough')) child = child.children[0];
    node.children[i] = child;
  }
  while (node.kind === 'district' && node.children.length === 1 && node.children[0].kind === 'folder') {
    node.children = node.children[0].children;
  }
  let sum = 0;
  for (const child of node.children) {
    weigh(child, maxBytes);
    sum += child.weight;
  }
  const pad = PAD[node.kind];
  node.weight = roundWeight(sum + 2 * pad * PERIMETER_ALLOWANCE * Math.sqrt(sum) + 4 * pad * pad);
  node.children.sort((a, b) => b.weight - a.weight || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.id - b.id);
}

const KIND_ORDER = { borough: 0, district: 1, folder: 2, file: 3 } as const;
const roundWeight = (w: number): number => Math.round(w * 256) / 256;

function inset(r: Rect, pad: number): Rect {
  const px = Math.min(pad, (r.x1 - r.x0) * 0.2);
  const pz = Math.min(pad, (r.z1 - r.z0) * 0.2);
  return { x0: r.x0 + px, z0: r.z0 + pz, x1: r.x1 - px, z1: r.z1 - pz };
}

/** Place cells, heaviest first, in rows along the shorter side while that keeps them closer to square. */
function squarify(cells: readonly Cell[], area: Rect, place: (cell: Cell, rect: Rect) => void): void {
  let total = 0;
  for (const c of cells) total += c.weight;
  const scale = ((area.x1 - area.x0) * (area.z1 - area.z0)) / total;
  let { x0, z0 } = area;
  const { x1, z1 } = area;
  let start = 0;
  while (start < cells.length) {
    const alongX = x1 - x0 < z1 - z0;
    const side = alongX ? x1 - x0 : z1 - z0;
    const largest = cells[start].weight * scale;
    let end = start;
    let sum = 0;
    let worst = Infinity;
    while (end < cells.length) {
      const smallest = cells[end].weight * scale;
      const next = sum + smallest;
      const ratio = Math.max((side * side * largest) / (next * next), (next * next) / (side * side * smallest));
      if (ratio > worst) break;
      worst = ratio;
      sum = next;
      end++;
    }
    const last = end === cells.length;
    const thickness = sum / side;
    const far = alongX ? (last ? z1 : z0 + thickness) : last ? x1 : x0 + thickness;
    let at = alongX ? x0 : z0;
    for (let i = start; i < end; i++) {
      // The last cell takes the edge itself, so rounding never leaves a gap or an overlap.
      const to = i === end - 1 ? (alongX ? x1 : z1) : at + (cells[i].weight * scale) / thickness;
      place(cells[i], alongX ? { x0: at, z0, x1: to, z1: far } : { x0, z0: at, x1: far, z1: to });
      at = to;
    }
    if (alongX) z0 = far;
    else x0 = far;
    start = end;
  }
}

function write(out: Float32Array, index: number, r: Rect): void {
  out[index * 4] = (r.x0 + r.x1) / 2;
  out[index * 4 + 1] = (r.z0 + r.z1) / 2;
  out[index * 4 + 2] = (r.x1 - r.x0) / 2;
  out[index * 4 + 3] = (r.z1 - r.z0) / 2;
}

/** The building covers exactly its file's footprint whenever its cell has room, so equal files get equal ground. */
function buildingRect(cellRect: Rect, wanted: number): Rect {
  const r = inset(cellRect, PAD.file);
  const width = r.x1 - r.x0;
  const depth = r.z1 - r.z0;
  const shrink = Math.min(1, Math.sqrt(wanted / (width * depth)));
  const dx = (width * (1 - shrink)) / 2;
  const dz = (depth * (1 - shrink)) / 2;
  return { x0: r.x0 + dx, z0: r.z0 + dz, x1: r.x1 - dx, z1: r.z1 - dz };
}

export function layoutCity(input: LayoutInput): CityLayout {
  const { fileCount, districts, files } = input;
  const layout: CityLayout = {
    width: 0,
    depth: 0,
    buildings: new Float32Array(fileCount * 4),
    lots: new Float32Array(fileCount * 4),
    districts: new Float32Array(districts.dir.length * 4),
    folders: new Float32Array(0),
    folderDepth: new Uint8Array(0),
  };
  if (fileCount === 0) return layout;

  const root = cityCell(input);
  weigh(root, files.maxBytes);
  layout.width = Math.sqrt(root.weight * CITY_ASPECT);
  layout.depth = root.weight / layout.width;

  const folders: Rect[] = [];
  const folderDepth: number[] = [];
  const place = (node: Cell, rect: Rect, depth: number): void => {
    if (node.kind === 'file') {
      write(layout.lots, node.id, inset(rect, LOT_INSET));
      write(layout.buildings, node.id, buildingRect(rect, footprintArea(files.maxBytes[node.id])));
      return;
    }
    const inner = inset(rect, PAD[node.kind]);
    if (node.kind === 'district') write(layout.districts, node.id, inner);
    if (node.kind === 'folder') {
      folders.push(inner);
      folderDepth.push(Math.min(depth, 255));
    }
    const childDepth = node.kind === 'folder' ? depth + 1 : depth;
    squarify(node.children, inner, (child, r) => place(child, r, childDepth));
  };
  place(root, { x0: -layout.width / 2, z0: -layout.depth / 2, x1: layout.width / 2, z1: layout.depth / 2 }, 0);

  layout.folders = new Float32Array(folders.length * 4);
  folders.forEach((r, i) => write(layout.folders, i, r));
  layout.folderDepth = Uint8Array.from(folderDepth);
  return layout;
}
