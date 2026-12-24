/**
 * A second reader of docs/FORMAT.md, written from the document and sharing nothing with src/, so that a
 * mistake in the app's own reader cannot hide itself. It reads only what the tests compare.
 */

const NONE = 0xffffffff;

export interface FileFacts {
  lines: number | null;
  functions: number;
  complexity: number;
  commits: number;
  churn: number;
  fixes: number;
}

export interface CityFacts {
  repo: string;
  head: string;
  commits: number;
  fileCount: number;
  /** Unix seconds, one per snapshot. */
  times: number[];
  districtCount: number;
  /** Paths at HEAD, or the last ones deleted files had. */
  paths: string[];
  alive: boolean[];
  parsed: boolean[];
  maxBytes: number[];
  /** Files that were renamed, whose path depends on the date. */
  renamed: boolean[];
  /** What is known of a file at a snapshot; `lines` is null when it does not exist then. */
  at(file: number, snapshot: number): FileFacts;
}

/** Hands out columns in the order they are listed, each padded to four bytes. */
class Section {
  #at: number;

  constructor(private readonly view: DataView, start: number, readonly byteLength: number, readonly rows: number) {
    this.#at = start;
  }

  column(bytes: 1 | 2 | 4, length: number): number[] {
    const read = { 1: this.view.getUint8, 2: this.view.getUint16, 4: this.view.getUint32 }[bytes];
    const values = Array.from({ length }, (_, i) => read.call(this.view, this.#at + i * bytes, true));
    this.skip(bytes * length);
    return values;
  }

  bytes(length: number): Uint8Array {
    const bytes = new Uint8Array(this.view.buffer, this.view.byteOffset + this.#at, length);
    this.skip(length);
    return bytes;
  }

  skip(length: number): void {
    this.#at += Math.ceil(length / 4) * 4;
  }
}

export function readCity(file: Buffer): CityFacts {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.toString('latin1', 0, 4) !== 'CCTY' || view.getUint16(4, true) !== 1) throw new Error('not a CCTY 1.x file');
  const sections = new Map<string, Section>();
  for (let i = 0; i < view.getUint32(12, true); i++) {
    const entry = 16 + i * 16;
    const [start, length, rows] = [4, 8, 12].map((field) => view.getUint32(entry + field, true));
    sections.set(file.toString('latin1', entry, entry + 4), new Section(view, start, length, rows));
  }
  const section = (tag: string): Section => {
    const found = sections.get(tag);
    if (!found) throw new Error(`section ${tag} is missing`);
    return found;
  };

  const metaSection = section('META');
  const meta = JSON.parse(Buffer.from(metaSection.bytes(metaSection.byteLength)).toString('utf8')) as {
    repo: { owner: string; name: string; head: string };
    counts: { commits: number };
  };

  const strs = section('STRS');
  const ends = strs.column(4, strs.rows + 1);
  const text = strs.bytes(ends[strs.rows]);
  const strings = Array.from({ length: strs.rows }, (_, i) => Buffer.from(text.subarray(ends[i], ends[i + 1])).toString('utf8'));

  const snap = section('SNAP');
  const times = snap.column(4, snap.rows);

  const dirs = section('DIRS');
  const parents = dirs.column(4, dirs.rows);
  const dirNames = dirs.column(4, dirs.rows);
  const dirPaths: string[] = [];
  parents.forEach((parent, d) => dirPaths.push(parent === NONE ? '' : `${dirPaths[parent]}${strings[dirNames[d]]}/`));

  const files = section('FILE');
  const names = files.column(4, files.rows);
  const homes = files.column(4, files.rows);
  const maxBytes = files.column(4, files.rows);
  files.skip(files.rows * 2);
  files.skip(files.rows);
  const flags = files.column(1, files.rows);

  const time = section('TIME');
  const timeRows = time.column(4, time.rows + 1);
  const entries = timeRows[time.rows];
  const sizes = { snap: time.column(1, entries), lines: time.column(4, entries), complexity: time.column(2, entries), functions: time.column(2, entries) };

  const heat = section('HEAT');
  const heatRows = heat.column(4, heat.rows + 1);
  const steps = heatRows[heat.rows];
  const activity = { snap: heat.column(1, steps), churn: heat.column(4, steps), commits: heat.column(2, steps), fixes: heat.column(2, steps) };

  const path = section('PATH');
  const pathRows = path.column(4, path.rows + 1);

  return {
    repo: `${meta.repo.owner}/${meta.repo.name}`,
    head: meta.repo.head,
    commits: meta.counts.commits,
    fileCount: files.rows,
    times,
    districtCount: section('DIST').rows,
    paths: names.map((name, f) => dirPaths[homes[f]] + strings[name]),
    alive: flags.map((flag) => (flag & 1) !== 0),
    parsed: flags.map((flag) => (flag & 4) !== 0),
    maxBytes,
    renamed: names.map((_, f) => pathRows[f] !== pathRows[f + 1]),
    at(file, snapshot) {
      const facts: FileFacts = { lines: null, functions: 0, complexity: 0, commits: 0, churn: 0, fixes: 0 };
      for (let i = timeRows[file]; i < timeRows[file + 1] && sizes.snap[i] <= snapshot; i++) {
        facts.lines = sizes.lines[i] === NONE ? null : sizes.lines[i];
        facts.functions = sizes.functions[i];
        facts.complexity = sizes.complexity[i];
      }
      for (let i = heatRows[file]; i < heatRows[file + 1] && activity.snap[i] <= snapshot; i++) {
        facts.commits += activity.commits[i];
        facts.churn += activity.churn[i];
        facts.fixes += activity.fixes[i];
      }
      return facts;
    },
  };
}
