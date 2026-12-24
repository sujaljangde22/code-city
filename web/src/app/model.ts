import { NONE, type City, type Csr } from '../types';

export interface FileSize { loc: number; complexity: number; functions: number }
export interface FileActivity { commits: number; churn: number; fixes: number }
export interface CouplingRow { file: number; together: number; strength: number; kind: number }
export interface YearTick { snapshot: number; year: number }
export interface PredictionInfo { score: number; rank: number; scored: number }

/** COUP.kind in docs/FORMAT.md. */
export const CouplingKind = { Imported: 0, Hidden: 1, Unknown: 2 } as const;

interface Adjacency { offsets: Uint32Array; edges: Uint32Array }

/** Read-side queries over a decoded city. Derived indexes are built once, on first use. */
export class CityModel {
  readonly lastSnapshot: number;
  readonly repo: string;
  #dirPaths: string[] | null = null;
  #outgoing: Adjacency | null = null;
  #incoming: Adjacency | null = null;
  #couplings: Adjacency | null = null;
  #activity: { edits: Float64Array; fixes: Float64Array } | null = null;
  #ranked: Float32Array | null = null;
  #standing: Uint32Array | null = null;

  constructor(readonly city: City) {
    this.lastSnapshot = Math.max(0, city.snapshotCount - 1);
    this.repo = `${city.meta.repo.owner}/${city.meta.repo.name}`;
  }

  time(snapshot: number): number {
    return this.city.snapshots.time[snapshot] ?? 0;
  }

  sha(snapshot: number): string {
    const bytes = this.city.snapshots.sha.subarray(snapshot * 20, snapshot * 20 + 20);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /** The last snapshot at or before a date; the first one if the date is earlier than all of them. */
  snapshotAt(unixSeconds: number): number {
    for (let s = this.lastSnapshot; s > 0; s--) if (this.time(s) <= unixSeconds) return s;
    return 0;
  }

  /** First snapshot of every year that has one. */
  yearTicks(): YearTick[] {
    const ticks: YearTick[] = [];
    let latest = -Infinity;
    for (let s = 0; s < this.city.snapshotCount; s++) {
      const year = new Date(this.time(s) * 1000).getUTCFullYear();
      if (year > latest) {
        ticks.push({ snapshot: s, year });
        latest = year;
      }
    }
    return ticks;
  }

  /** Path at HEAD, or the last one a deleted file had. */
  path(file: number): string {
    const { files, strings } = this.city;
    const dir = this.#dirs()[files.dir[file]] ?? '';
    return dir + strings[files.name[file]];
  }

  pathAt(file: number, snapshot: number): string {
    const { paths, strings } = this.city;
    const row = lastEntry(paths, paths.snap, file, snapshot);
    if (row !== null) return strings[paths.path[row]];
    const [start, end] = range(paths, file);
    return start < end ? strings[paths.path[start]] : this.path(file);
  }

  /** Every other path this file has had, most recent first. */
  otherPaths(file: number, snapshot: number): string[] {
    const { paths, strings } = this.city;
    const [start, end] = range(paths, file);
    const seen = new Set<string>();
    for (let i = end - 1; i >= start; i--) seen.add(strings[paths.path[i]]);
    seen.delete(this.pathAt(file, snapshot));
    return [...seen];
  }

  /**
   * By current path, else by a former one. A file that was deleted and made again is two buildings with one
   * path: the living one comes first, and `nth` reaches the others.
   */
  findByPath(path: string, nth = 0): number | null {
    const same = this.#samePath(path);
    if (same.length > 0) return same[nth] ?? same[0];
    for (let file = 0; file < this.city.fileCount; file++) {
      if (this.otherPaths(file, this.lastSnapshot).includes(path)) return file;
    }
    return null;
  }

  /** The `nth` with which `findByPath` gives this file back. */
  nthOfPath(file: number): number {
    return this.#samePath(this.path(file)).indexOf(file);
  }

  /** Null when the file does not exist in that snapshot. */
  sizeAt(file: number, snapshot: number): FileSize | null {
    const { time } = this.city;
    const row = lastEntry(time, time.snap, file, snapshot);
    if (row === null || time.loc[row] === NONE) return null;
    return { loc: time.loc[row], complexity: time.complexity[row], functions: time.functions[row] };
  }

  /** First and last snapshots in which the file exists, or null if it never does. */
  lifespan(file: number): { from: number; to: number } | null {
    const { time } = this.city;
    const [start, end] = range(time, file);
    let from: number | null = null;
    let to = 0;
    for (let i = start; i < end; i++) {
      if (time.loc[i] === NONE) continue;
      from ??= time.snap[i];
      to = i + 1 < end ? time.snap[i + 1] - 1 : this.lastSnapshot;
    }
    return from === null ? null : { from, to };
  }

  /** Lines in every snapshot; NaN where the file is absent. */
  sizeSeries(file: number): Float64Array {
    const { time } = this.city;
    const series = new Float64Array(this.city.snapshotCount).fill(NaN);
    const [start, end] = range(time, file);
    for (let i = start; i < end; i++) {
      const until = i + 1 < end ? time.snap[i + 1] : series.length;
      series.fill(time.loc[i] === NONE ? NaN : time.loc[i], time.snap[i], until);
    }
    return series;
  }

  /** How many files exist in the given snapshot. */
  standing(snapshot: number): number {
    if (this.#standing) return this.#standing[snapshot];
    const { time, fileCount, snapshotCount } = this.city;
    // Arrivals less departures first, then their running total.
    const change = new Int32Array(snapshotCount + 1);
    for (let file = 0; file < fileCount; file++) {
      const [start, end] = range(time, file);
      for (let i = start; i < end; i++) {
        if (time.loc[i] === NONE) continue;
        change[time.snap[i]]++;
        change[i + 1 < end ? time.snap[i + 1] : snapshotCount]--;
      }
    }
    let now = 0;
    this.#standing = Uint32Array.from({ length: snapshotCount }, (_, s) => (now += change[s]));
    return this.#standing[snapshot];
  }

  /** Totals from the first commit up to and including `snapshot`. */
  activityUpTo(file: number, snapshot: number): FileActivity {
    const { heat } = this.city;
    const total = { commits: 0, churn: 0, fixes: 0 };
    const [start, end] = range(heat, file);
    for (let i = start; i < end && heat.snap[i] <= snapshot; i++) {
      total.commits += heat.commits[i];
      total.churn += heat.churn[i];
      total.fixes += heat.fixes[i];
    }
    return total;
  }

  authors(file: number): { distinct: number; top: { name: string; commits: number }[] } {
    const { authors, strings } = this.city;
    const [start, end] = range(authors, file);
    const top = [];
    for (let i = start; i < end; i++) top.push({ name: strings[authors.author[i]], commits: authors.commits[i] });
    return { distinct: authors.distinct[file] ?? top.length, top };
  }

  /** Files this one imports in the given snapshot. */
  importsOf(file: number, snapshot: number): number[] {
    const { imports } = this.city;
    this.#outgoing ??= index(this.city.fileCount, imports.src);
    return this.#edges(this.#outgoing, file, snapshot, imports.dst);
  }

  importersOf(file: number, snapshot: number): number[] {
    const { imports } = this.city;
    this.#incoming ??= index(this.city.fileCount, imports.dst);
    return this.#edges(this.#incoming, file, snapshot, imports.src);
  }

  /** Files that often change in the same commit as this one, over the whole history. */
  couplings(file: number): CouplingRow[] {
    const { coupling } = this.city;
    this.#couplings ??= index(this.city.fileCount, coupling.a, coupling.b);
    const rows: CouplingRow[] = [];
    const [start, end] = range(this.#couplings, file);
    for (let i = start; i < end; i++) {
      const pair = this.#couplings.edges[i];
      rows.push({
        file: coupling.a[pair] === file ? coupling.b[pair] : coupling.a[pair],
        together: coupling.together[pair],
        strength: coupling.strength[pair] / 65535,
        kind: coupling.kind[pair],
      });
    }
    return rows.sort((x, y) => y.together - x.together || y.strength - x.strength);
  }

  prediction(file: number): PredictionInfo | null {
    const scores = this.city.prediction;
    const score = scores?.[file];
    if (!scores || score === undefined || Number.isNaN(score)) return null;
    this.#ranked ??= scores.filter((s) => !Number.isNaN(s)).sort().reverse();
    return { score, rank: this.#ranked.indexOf(score) + 1, scored: this.#ranked.length };
  }

  /**
   * File edits per snapshot step, and how many of them came from bug-fix commits. HEAT is per file, so
   * a commit that touches ten files counts ten times.
   */
  activity(): { edits: Float64Array; fixes: Float64Array } {
    if (this.#activity) return this.#activity;
    const { heat, snapshotCount } = this.city;
    const edits = new Float64Array(snapshotCount);
    const fixes = new Float64Array(snapshotCount);
    for (let i = 0; i < heat.snap.length; i++) {
      edits[heat.snap[i]] += heat.commits[i];
      fixes[heat.snap[i]] += heat.fixes[i];
    }
    return (this.#activity = { edits, fixes });
  }

  #samePath(path: string): number[] {
    const { flags } = this.city.files;
    const same: number[] = [];
    for (let file = 0; file < this.city.fileCount; file++) if (this.path(file) === path) same.push(file);
    return same.sort((a, b) => (flags[b] & 1) - (flags[a] & 1) || a - b);
  }

  #edges(adjacency: Adjacency, file: number, snapshot: number, other: Uint32Array): number[] {
    const { imports } = this.city;
    const found = new Set<number>();
    const [start, end] = range(adjacency, file);
    for (let i = start; i < end; i++) {
      const edge = adjacency.edges[i];
      if (imports.from[edge] <= snapshot && snapshot <= imports.to[edge]) found.add(other[edge]);
    }
    return [...found].sort((a, b) => (this.path(a) < this.path(b) ? -1 : 1));
  }

  /** Directory paths with a trailing slash; the root is the empty string. */
  #dirs(): string[] {
    if (this.#dirPaths) return this.#dirPaths;
    const { dirs, strings } = this.city;
    const paths: string[] = [];
    for (let d = 0; d < dirs.parent.length; d++) {
      const parent = dirs.parent[d];
      paths.push(parent === NONE ? '' : `${paths[parent]}${strings[dirs.name[d]]}/`);
    }
    return (this.#dirPaths = paths);
  }
}

function range(csr: Csr, row: number): [number, number] {
  return [csr.offsets[row] ?? 0, csr.offsets[row + 1] ?? 0];
}

/** The entry of `row` in force at `snapshot`. */
function lastEntry(csr: Csr, snaps: Uint8Array, row: number, snapshot: number): number | null {
  const [start, end] = range(csr, row);
  let found: number | null = null;
  for (let i = start; i < end && snaps[i] <= snapshot; i++) found = i;
  return found;
}

/** Groups edge numbers by the file at either of the given ends. */
function index(fileCount: number, ...ends: Uint32Array[]): Adjacency {
  const offsets = new Uint32Array(fileCount + 1);
  for (const end of ends) for (const file of end) offsets[file + 1]++;
  for (let f = 0; f < fileCount; f++) offsets[f + 1] += offsets[f];
  const cursor = offsets.slice();
  const edges = new Uint32Array(offsets[fileCount] ?? 0);
  for (const end of ends) end.forEach((file, edge) => (edges[cursor[file]++] = edge));
  return { offsets, edges };
}
