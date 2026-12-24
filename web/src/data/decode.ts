/** Reader for the CCTY container. The contract is docs/FORMAT.md; the writer is the Python engine. */
import { NONE, type City, type CityMeta, type DistrictChunk } from '../types';

const MAGIC = 0x59544343; // "CCTY" read as a little-endian u32
const MAJOR = 1;
const FLAG_PARTIAL = 1;
const HEADER_BYTES = 16;
const ENTRY_BYTES = 16;
const MAX_SECTIONS = 256;
const MAX_SNAPSHOTS = 120;

export class FormatError extends Error {
  override name = 'FormatError';
}

type Column = 'u8' | 'u16' | 'u32' | 'f32';
interface ColumnTypes { u8: Uint8Array; u16: Uint16Array; u32: Uint32Array; f32: Float32Array }
const COLUMN_BYTES: Record<Column, number> = { u8: 1, u16: 2, u32: 4, f32: 4 };

/** Walks one section, handing out zero-copy column views and refusing to leave its bounds. */
class Section {
  private at = 0;

  constructor(
    private readonly buffer: ArrayBuffer,
    readonly tag: string,
    private readonly offset: number,
    readonly byteLength: number,
    readonly rows: number,
  ) {}

  take<T extends Column>(type: T, length: number): ColumnTypes[T] {
    const bytes = length * COLUMN_BYTES[type];
    if (this.at + bytes > this.byteLength) throw new FormatError(`${this.tag}: column out of bounds`);
    const start = this.offset + this.at;
    this.at += Math.ceil(bytes / 4) * 4;
    switch (type) {
      case 'u8': return new Uint8Array(this.buffer, start, length) as ColumnTypes[T];
      case 'u16': return new Uint16Array(this.buffer, start, length) as ColumnTypes[T];
      case 'u32': return new Uint32Array(this.buffer, start, length) as ColumnTypes[T];
      default: return new Float32Array(this.buffer, start, length) as ColumnTypes[T];
    }
  }

  /** `rows + 1` offsets that start at 0 and never decrease. */
  offsets(): Uint32Array {
    const offsets = this.take('u32', this.rows + 1);
    if (offsets[0] !== 0) throw new FormatError(`${this.tag}: offsets must start at 0`);
    for (let i = 0; i < this.rows; i++) {
      if (offsets[i + 1] < offsets[i]) throw new FormatError(`${this.tag}: offsets decrease at row ${i}`);
    }
    return offsets;
  }

  rest(): Uint8Array {
    return this.take('u8', this.byteLength - this.at);
  }
}

interface Container { partial: boolean; sections: Map<string, Section> }

function open(buffer: ArrayBuffer): Container {
  if (buffer.byteLength < HEADER_BYTES) throw new FormatError('truncated header');
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== MAGIC) throw new FormatError('not a Code City file (wrong magic)');
  const major = view.getUint16(4, true);
  if (major !== MAJOR) throw new FormatError(`unsupported format version ${major}; this app reads version ${MAJOR}`);
  const count = view.getUint32(12, true);
  if (count > MAX_SECTIONS || HEADER_BYTES + count * ENTRY_BYTES > buffer.byteLength) {
    throw new FormatError('truncated section table');
  }
  const sections = new Map<string, Section>();
  for (let i = 0; i < count; i++) {
    const at = HEADER_BYTES + i * ENTRY_BYTES;
    const tag = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
    const offset = view.getUint32(at + 4, true);
    const byteLength = view.getUint32(at + 8, true);
    if (offset % 4 !== 0 || offset + byteLength > buffer.byteLength) throw new FormatError(`${tag}: section out of bounds`);
    if (sections.has(tag)) throw new FormatError(`${tag}: duplicate section`);
    sections.set(tag, new Section(buffer, tag, offset, byteLength, view.getUint32(at + 12, true)));
  }
  return { partial: (view.getUint32(8, true) & FLAG_PARTIAL) !== 0, sections };
}

function required(container: Container, tag: string): Section {
  const section = container.sections.get(tag);
  if (!section) throw new FormatError(`${tag}: missing section`);
  return section;
}

/** A per-file section, or null when absent. */
function perFile(container: Container, tag: string, files: number): Section | null {
  const section = container.sections.get(tag);
  if (!section) return null;
  if (section.rows !== files) throw new FormatError(`${tag}: ${section.rows} rows for ${files} files`);
  return section;
}

function checkBelow(values: Uint8Array | Uint16Array | Uint32Array, limit: number, what: string, allowNone = false): void {
  for (const value of values) {
    if (value >= limit && !(allowNone && value === NONE)) throw new FormatError(`${what}: index ${value} out of range (${limit})`);
  }
}

function readJson(section: Section): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8').decode(section.rest()));
  } catch {
    throw new FormatError('META: invalid JSON');
  }
}

function readStrings(section: Section): string[] {
  const offsets = section.offsets();
  const bytes = section.rest();
  if (offsets[section.rows] > bytes.length) throw new FormatError('STRS: text out of bounds');
  const decoder = new TextDecoder('utf-8');
  const all = decoder.decode(bytes);
  const strings = new Array<string>(section.rows);
  // One decode and cheap slices when the text is plain ASCII, which file names nearly always are.
  const ascii = all.length === bytes.length;
  for (let i = 0; i < section.rows; i++) {
    strings[i] = ascii ? all.slice(offsets[i], offsets[i + 1]) : decoder.decode(bytes.subarray(offsets[i], offsets[i + 1]));
  }
  return strings;
}

function readTime(section: Section | null, rows: number, snapshots: number): City['time'] {
  const offsets = section?.offsets() ?? new Uint32Array(rows + 1);
  const n = offsets[rows];
  const time = {
    offsets,
    snap: section?.take('u8', n) ?? new Uint8Array(0),
    loc: section?.take('u32', n) ?? new Uint32Array(0),
    complexity: section?.take('u16', n) ?? new Uint16Array(0),
    functions: section?.take('u16', n) ?? new Uint16Array(0),
  };
  checkBelow(time.snap, snapshots, 'TIME.snap');
  checkIncreasing(offsets, time.snap, 'TIME');
  return time;
}

function checkIncreasing(offsets: Uint32Array, snap: Uint8Array, tag: string): void {
  for (let row = 0; row + 1 < offsets.length; row++) {
    for (let i = offsets[row] + 1; i < offsets[row + 1]; i++) {
      if (snap[i] <= snap[i - 1]) throw new FormatError(`${tag}: snapshots not increasing in row ${row}`);
    }
  }
}

function checkMeta(value: unknown): CityMeta {
  const meta = value as CityMeta | null;
  if (typeof meta !== 'object' || meta === null || typeof meta.repo?.owner !== 'string' || typeof meta.repo.name !== 'string') {
    throw new FormatError('META: repo is missing');
  }
  return meta;
}

/** Decode and validate a full city or a skeleton. Columns are views into `buffer`, which must not be changed. */
export function decodeCity(buffer: ArrayBuffer): City {
  const container = open(buffer);
  const meta = checkMeta(readJson(required(container, 'META')));
  const strings = readStrings(required(container, 'STRS'));

  const snap = required(container, 'SNAP');
  const S = snap.rows;
  if (S < 1 || S > MAX_SNAPSHOTS) throw new FormatError(`SNAP: ${S} snapshots; expected 1 to ${MAX_SNAPSHOTS}`);
  const snapshots = { time: snap.take('u32', S), mainlineIndex: snap.take('u32', S), sha: snap.take('u8', 20 * S) };

  const dirSection = required(container, 'DIRS');
  const D = dirSection.rows;
  const dirs = { parent: dirSection.take('u32', D), name: dirSection.take('u32', D) };
  checkBelow(dirs.name, strings.length, 'DIRS.name');
  for (let i = 0; i < D; i++) {
    if (i === 0 ? dirs.parent[0] !== NONE : dirs.parent[i] >= i) throw new FormatError(`DIRS: bad parent at row ${i}`);
  }

  const fileSection = required(container, 'FILE');
  const F = fileSection.rows;
  const files = {
    name: fileSection.take('u32', F),
    dir: fileSection.take('u32', F),
    maxBytes: fileSection.take('u32', F),
    district: fileSection.take('u16', F),
    lang: fileSection.take('u8', F),
    flags: fileSection.take('u8', F),
  };
  checkBelow(files.name, strings.length, 'FILE.name');
  checkBelow(files.dir, D, 'FILE.dir');

  const dist = required(container, 'DIST');
  const districts = { dir: dist.take('u32', dist.rows), firstFile: dist.take('u32', dist.rows), fileCount: dist.take('u32', dist.rows) };
  checkBelow(districts.dir, D, 'DIST.dir');
  let next = 0;
  for (let k = 0; k < dist.rows; k++) {
    if (districts.firstFile[k] !== next) throw new FormatError(`DIST: district ${k} is not contiguous`);
    next += districts.fileCount[k];
    if (next > F) throw new FormatError(`DIST: district ${k} runs past the last file`);
    for (let i = districts.firstFile[k]; i < next; i++) {
      if (files.district[i] !== k) throw new FormatError(`FILE: file ${i} is outside its district`);
    }
  }
  if (next !== F) throw new FormatError('DIST: files without a district');

  const time = readTime(perFile(container, 'TIME', F), F, S);

  const heatSection = perFile(container, 'HEAT', F);
  const heatOffsets = heatSection?.offsets() ?? new Uint32Array(F + 1);
  const heatRows = heatOffsets[F];
  const heat = {
    offsets: heatOffsets,
    snap: heatSection?.take('u8', heatRows) ?? new Uint8Array(0),
    churn: heatSection?.take('u32', heatRows) ?? new Uint32Array(0),
    commits: heatSection?.take('u16', heatRows) ?? new Uint16Array(0),
    fixes: heatSection?.take('u16', heatRows) ?? new Uint16Array(0),
  };
  checkBelow(heat.snap, S, 'HEAT.snap');

  const authSection = perFile(container, 'AUTH', F);
  const authOffsets = authSection?.offsets() ?? new Uint32Array(F + 1);
  const authors = {
    offsets: authOffsets,
    author: authSection?.take('u32', authOffsets[F]) ?? new Uint32Array(0),
    commits: authSection?.take('u16', authOffsets[F]) ?? new Uint16Array(0),
    distinct: authSection?.take('u16', F) ?? new Uint16Array(F),
  };
  checkBelow(authors.author, strings.length, 'AUTH.author');

  const impt = container.sections.get('IMPT');
  const E = impt?.rows ?? 0;
  const imports = {
    src: impt?.take('u32', E) ?? new Uint32Array(0),
    dst: impt?.take('u32', E) ?? new Uint32Array(0),
    from: impt?.take('u8', E) ?? new Uint8Array(0),
    to: impt?.take('u8', E) ?? new Uint8Array(0),
  };
  checkBelow(imports.src, F, 'IMPT.src');
  checkBelow(imports.dst, F, 'IMPT.dst');
  checkBelow(imports.from, S, 'IMPT.from');
  checkBelow(imports.to, S, 'IMPT.to');

  const coup = container.sections.get('COUP');
  const P = coup?.rows ?? 0;
  const coupling = {
    a: coup?.take('u32', P) ?? new Uint32Array(0),
    b: coup?.take('u32', P) ?? new Uint32Array(0),
    together: coup?.take('u16', P) ?? new Uint16Array(0),
    strength: coup?.take('u16', P) ?? new Uint16Array(0),
    kind: coup?.take('u8', P) ?? new Uint8Array(0),
  };
  checkBelow(coupling.a, F, 'COUP.a');
  checkBelow(coupling.b, F, 'COUP.b');

  const pathSection = perFile(container, 'PATH', F);
  const pathOffsets = pathSection?.offsets() ?? new Uint32Array(F + 1);
  const paths = {
    offsets: pathOffsets,
    snap: pathSection?.take('u8', pathOffsets[F]) ?? new Uint8Array(0),
    path: pathSection?.take('u32', pathOffsets[F]) ?? new Uint32Array(0),
  };
  checkBelow(paths.path, strings.length, 'PATH.path');

  return {
    partial: container.partial,
    meta,
    strings,
    fileCount: F,
    snapshotCount: S,
    snapshots,
    dirs,
    districts,
    files,
    time,
    heat,
    authors,
    imports,
    coupling,
    paths,
    prediction: perFile(container, 'PRED', F)?.take('f32', F) ?? null,
  };
}

/** Decode one streamed district. Its file indices are only checked against the city when it is applied. */
export function decodeDistrict(buffer: ArrayBuffer): DistrictChunk {
  const container = open(buffer);
  if (!container.partial) throw new FormatError('expected a district chunk, got a full city');
  const meta = readJson(required(container, 'META')) as { district?: unknown; firstFile?: unknown } | null;
  const { district, firstFile } = meta ?? {};
  if (!Number.isInteger(district) || !Number.isInteger(firstFile)) throw new FormatError('META: not a district chunk');
  const time = required(container, 'TIME');
  return { district: district as number, firstFile: firstFile as number, time: readTime(time, time.rows, MAX_SNAPSHOTS) };
}
