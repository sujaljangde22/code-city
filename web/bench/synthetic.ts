/**
 * SYNTHETIC cities for load tests and layout properties. They only imitate the shape of real repositories
 * (log-normal file sizes, a few files that get most of the commits) and must never be shown as a real one:
 * the owner is always "synthetic".
 */
import { NONE, type City } from '../src/types';
import { seeded } from './random';

export interface SyntheticOptions { files: number; snapshots?: number; seed?: number }

const LANGS = [1, 1, 1, 3, 3, 5, 2, 4, 14, 13, 15, 16, 7, 8, 6];
const WORDS = ['core', 'api', 'auth', 'views', 'models', 'utils', 'server', 'client', 'jobs', 'cache', 'forms', 'search', 'admin', 'i18n', 'media', 'graph'];

class Rows {
  readonly offsets: number[] = [0];
  readonly columns: number[][];
  constructor(width: number) {
    this.columns = Array.from({ length: width }, () => []);
  }
  add(...values: number[]): void {
    values.forEach((v, i) => this.columns[i].push(v));
  }
  end(): void {
    this.offsets.push(this.columns[0].length);
  }
}

export function syntheticCity({ files: F, snapshots: S = 120, seed = 1 }: SyntheticOptions): City {
  const random = seeded(seed);
  const pick = (n: number): number => Math.floor(random() * n);
  const normal = (): number => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const strings: string[] = [''];
  const intern = new Map<string, number>([['', 0]]);
  const string = (text: string): number => {
    let index = intern.get(text);
    if (index === undefined) {
      index = strings.push(text) - 1;
      intern.set(text, index);
    }
    return index;
  };

  const parent = [NONE];
  const dirName = [0];
  const addDir = (under: number, name: string): number => {
    dirName.push(string(name));
    return parent.push(under) - 1;
  };
  const K = Math.max(1, Math.min(40, Math.round(Math.sqrt(F) / 2.4)));
  const share = Array.from({ length: K }, () => Math.exp(normal() * 0.9));
  const total = share.reduce((a, b) => a + b, 0);
  const district = { dir: [] as number[], firstFile: [] as number[], fileCount: [] as number[] };
  const file = { name: [] as number[], dir: [] as number[], maxBytes: [] as number[], district: [] as number[], lang: [] as number[], flags: [] as number[] };
  const src = addDir(0, 'src');
  for (let k = 0; k < K; k++) {
    const left = F - file.name.length;
    const count = k === K - 1 ? left : Math.min(left - (K - 1 - k), Math.max(1, Math.round((share[k] / total) * F)));
    const top = addDir(k % 3 === 0 ? 0 : src, `${WORDS[k % WORDS.length]}${k >= WORDS.length ? k : ''}`);
    const dirs = [top];
    for (let i = 0; i < count / 9; i++) dirs.push(addDir(dirs[pick(dirs.length)], `${WORDS[pick(WORDS.length)]}_${i}`));
    const lang = LANGS[pick(LANGS.length)];
    district.dir.push(top);
    district.firstFile.push(file.name.length);
    district.fileCount.push(count);
    for (let i = 0; i < count; i++) {
      file.name.push(string(`file_${file.name.length}`));
      file.dir.push(dirs[pick(dirs.length)]);
      file.district.push(k);
      file.lang.push(random() < 0.8 ? lang : LANGS[pick(LANGS.length)]);
    }
  }

  const start = 1_420_000_000;
  const time = Uint32Array.from({ length: S }, (_, s) => start + s * 30 * 86_400);
  const timeRows = new Rows(4);
  const heatRows = new Rows(4);
  const authorRows = new Rows(2);
  const people = Array.from({ length: 24 }, (_, i) => string(`Synthetic Author ${i + 1}`));
  const prediction = new Float32Array(F);
  for (let i = 0; i < F; i++) {
    const finalLoc = Math.max(1, Math.round(Math.exp(4.6 + normal() * 1.15)));
    const born = random() < 0.12 ? 0 : pick(S);
    const died = random() < 0.15 ? born + 1 + pick(S) : S;
    const busy = Math.pow(random(), 6);
    let loc = finalLoc * (0.2 + 0.5 * random());
    let largest = 0;
    let fixes = 0;
    for (let s = born; s < Math.min(S, died); s++) {
      const commits = s === born ? 1 : random() < 0.03 + busy * 0.8 ? 1 + pick(1 + Math.round(busy * 8)) : 0;
      if (commits === 0) continue;
      loc += (finalLoc - loc) * 0.35 * random();
      const lines = Math.max(1, Math.round(loc));
      largest = Math.max(largest, lines);
      timeRows.add(s, lines, Math.round(lines / 6), Math.round(lines / 18));
      const fixed = random() < 0.3 ? Math.ceil(commits / 2) : 0;
      fixes += fixed;
      heatRows.add(s, Math.round(lines * 0.2) + 1, commits, fixed);
    }
    if (died < S) timeRows.add(died, NONE, 0, 0);
    timeRows.end();
    heatRows.end();
    authorRows.add(people[pick(people.length)], 1);
    authorRows.end();
    file.maxBytes.push(largest * 34);
    file.flags.push((died >= S ? 1 : 0) | 4);
    prediction[i] = died >= S && file.lang[i] <= 5 ? 1 - Math.exp(-(fixes + random()) / 12) : NaN;
  }

  const imports = { src: [] as number[], dst: [] as number[], from: [] as number[], to: [] as number[] };
  for (let i = 0; i < F; i++) {
    const near = file.district[i];
    for (let n = pick(6); n > 0; n--) {
      const local = random() < 0.7;
      const dst = local ? district.firstFile[near] + pick(district.fileCount[near]) : Math.floor(Math.pow(random(), 3) * F);
      if (dst === i) continue;
      const from = pick(S);
      imports.src.push(i);
      imports.dst.push(dst);
      imports.from.push(from);
      imports.to.push(random() < 0.8 ? S - 1 : from + pick(S - from));
    }
  }
  const coupling = { a: [] as number[], b: [] as number[], together: [] as number[], strength: [] as number[], kind: [] as number[] };
  for (let n = 0; n < F / 2; n++) {
    const a = pick(F);
    const b = pick(F);
    if (a === b) continue;
    coupling.a.push(Math.min(a, b));
    coupling.b.push(Math.max(a, b));
    coupling.together.push(5 + pick(20));
    coupling.strength.push(Math.round((0.3 + 0.6 * random()) * 65_535));
    coupling.kind.push(pick(3));
  }

  const u32 = (v: number[]): Uint32Array => Uint32Array.from(v);
  const u16 = (v: number[]): Uint16Array => Uint16Array.from(v);
  const u8 = (v: number[]): Uint8Array => Uint8Array.from(v);
  return {
    partial: false,
    meta: {
      engine: 'synthetic',
      repo: { owner: 'synthetic', name: `${F}-files`, head: '0'.repeat(40), branch: 'main' },
      generatedAt: time[S - 1],
      counts: { commits: 0, mainline: 0, files: F, authors: people.length, excludedBinary: 0, excludedGenerated: 0, excludedByLimit: 0 },
      params: { seed },
      timingsMs: {},
      warnings: ['Synthetic data for load tests. Not a real repository.'],
    },
    strings,
    fileCount: F,
    snapshotCount: S,
    snapshots: { time, mainlineIndex: Uint32Array.from(time, (_, s) => s), sha: new Uint8Array(20 * S) },
    dirs: { parent: u32(parent), name: u32(dirName) },
    districts: { dir: u32(district.dir), firstFile: u32(district.firstFile), fileCount: u32(district.fileCount) },
    files: { name: u32(file.name), dir: u32(file.dir), maxBytes: u32(file.maxBytes), district: u16(file.district), lang: u8(file.lang), flags: u8(file.flags) },
    time: { offsets: u32(timeRows.offsets), snap: u8(timeRows.columns[0]), loc: u32(timeRows.columns[1]), complexity: u16(timeRows.columns[2]), functions: u16(timeRows.columns[3]) },
    heat: { offsets: u32(heatRows.offsets), snap: u8(heatRows.columns[0]), churn: u32(heatRows.columns[1]), commits: u16(heatRows.columns[2]), fixes: u16(heatRows.columns[3]) },
    authors: { offsets: u32(authorRows.offsets), author: u32(authorRows.columns[0]), commits: u16(authorRows.columns[1]), distinct: Uint16Array.from({ length: F }, () => 1) },
    imports: { src: u32(imports.src), dst: u32(imports.dst), from: u8(imports.from), to: u8(imports.to) },
    coupling: { a: u32(coupling.a), b: u32(coupling.b), together: u16(coupling.together), strength: u16(coupling.strength), kind: u8(coupling.kind) },
    paths: { offsets: new Uint32Array(F + 1), snap: new Uint8Array(0), path: new Uint32Array(0) },
    prediction,
  };
}
