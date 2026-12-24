import { NONE, type City, type Csr } from '../../src/types';

/** One synthetic file for tests: `sizes` are [snapshot, lines | null], `heat` is [snapshot, churn, commits, fixes]. */
export interface TestFile {
  path: string;
  lang?: number;
  sizes?: [number, number | null][];
  heat?: [number, number, number, number][];
  authors?: [string, number][];
  /** [snapshot, full path] in order; only for renamed files. */
  renames?: [number, string][];
  score?: number;
}

export interface TestCity {
  files: TestFile[];
  /** Unix seconds, one per snapshot. */
  times: number[];
  imports?: [number, number, number, number][];
  /** [a, b, together, kind] */
  coupling?: [number, number, number, number][];
}

export const day = (iso: string): number => Date.parse(`${iso}T00:00:00Z`) / 1000;

export const TEST_SHA = 'ab'.repeat(20);

/** Builds a decoded city from plain rows. Files have to be in path order, grouped by top-level folder. */
export function testCity({ files, times, imports = [], coupling = [] }: TestCity): City {
  const strings: string[] = [];
  const intern = (text: string): number => (strings.includes(text) ? strings.indexOf(text) : strings.push(text) - 1);
  const dirs = [{ path: '', parent: NONE, name: intern('') }];
  const dirOf = (path: string): number => {
    const known = dirs.findIndex((d) => d.path === path);
    if (known >= 0) return known;
    const cut = path.lastIndexOf('/', path.length - 2) + 1;
    const parent = dirOf(path.slice(0, cut));
    return dirs.push({ path, parent, name: intern(path.slice(cut, -1)) }) - 1;
  };
  const split = files.map(({ path }) => {
    const cut = path.lastIndexOf('/') + 1;
    return { dir: dirOf(path.slice(0, cut)), name: intern(path.slice(cut)) };
  });
  const rows = <T>(pick: (file: TestFile) => T[] | undefined): Csr & { rows: T[] } => {
    const all: T[] = [];
    const offsets = [0];
    for (const file of files) offsets.push(all.push(...(pick(file) ?? [])));
    return { offsets: Uint32Array.from(offsets), rows: all };
  };
  const sizes = rows<[number, number | null]>((f) => f.sizes ?? [[0, 10]]);
  const heat = rows((f) => f.heat);
  const authors = rows((f) => f.authors);
  const renames = rows((f) => f.renames);
  const last = times.length - 1;

  return {
    partial: false,
    meta: {
      engine: 'test',
      repo: { owner: 'pallets', name: 'flask', head: TEST_SHA, branch: 'main' },
      generatedAt: times[last],
      counts: { commits: 9, mainline: times.length, files: files.length, authors: 1, excludedBinary: 0, excludedGenerated: 0, excludedByLimit: 0 },
      params: { maxSnapshots: 120, couplingMaxFiles: 30, couplingMinTogether: 5, couplingMinStrength: 0.3 },
      timingsMs: {},
      warnings: [],
      prediction: { model: 'most-changed-files', horizonDays: 180, cutoff: times[last], inTrainingSet: false, withinTestedRange: true },
    },
    strings,
    fileCount: files.length,
    snapshotCount: times.length,
    snapshots: { time: Uint32Array.from(times), mainlineIndex: Uint32Array.from(times.keys()), sha: new Uint8Array(20 * times.length).fill(0xab) },
    dirs: { parent: Uint32Array.from(dirs, (d) => d.parent), name: Uint32Array.from(dirs, (d) => d.name) },
    districts: { dir: Uint32Array.of(0), firstFile: Uint32Array.of(0), fileCount: Uint32Array.of(files.length) },
    files: {
      name: Uint32Array.from(split, (s) => s.name),
      dir: Uint32Array.from(split, (s) => s.dir),
      maxBytes: Uint32Array.from(files, (f) => 40 * Math.max(...(f.sizes ?? [[0, 10]]).map(([, loc]) => loc ?? 0))),
      district: new Uint16Array(files.length),
      lang: Uint8Array.from(files, (f) => f.lang ?? 1),
      flags: Uint8Array.from(files, (f) => (f.sizes?.at(-1)?.[1] === null ? 0 : 1)),
    },
    time: {
      offsets: sizes.offsets,
      snap: Uint8Array.from(sizes.rows, ([s]) => s),
      loc: Uint32Array.from(sizes.rows, ([, loc]) => loc ?? NONE),
      complexity: Uint16Array.from(sizes.rows, ([, loc]) => Math.ceil((loc ?? 0) / 10)),
      functions: Uint16Array.from(sizes.rows, ([, loc]) => Math.floor((loc ?? 0) / 20)),
    },
    heat: {
      offsets: heat.offsets,
      snap: Uint8Array.from(heat.rows, (r) => r[0]),
      churn: Uint32Array.from(heat.rows, (r) => r[1]),
      commits: Uint16Array.from(heat.rows, (r) => r[2]),
      fixes: Uint16Array.from(heat.rows, (r) => r[3]),
    },
    authors: {
      offsets: authors.offsets,
      author: Uint32Array.from(authors.rows, ([name]) => intern(name)),
      commits: Uint16Array.from(authors.rows, ([, n]) => n),
      distinct: Uint16Array.from(files, (f) => f.authors?.length ?? 0),
    },
    imports: {
      src: Uint32Array.from(imports, (e) => e[0]),
      dst: Uint32Array.from(imports, (e) => e[1]),
      from: Uint8Array.from(imports, (e) => e[2]),
      to: Uint8Array.from(imports, (e) => e[3]),
    },
    coupling: {
      a: Uint32Array.from(coupling, (c) => c[0]),
      b: Uint32Array.from(coupling, (c) => c[1]),
      together: Uint16Array.from(coupling, (c) => c[2]),
      strength: new Uint16Array(coupling.length).fill(30_000),
      kind: Uint8Array.from(coupling, (c) => c[3]),
    },
    paths: {
      offsets: renames.offsets,
      snap: Uint8Array.from(renames.rows, ([s]) => s),
      path: Uint32Array.from(renames.rows, ([, path]) => intern(path)),
    },
    prediction: files.some((f) => f.score !== undefined) ? Float32Array.from(files, (f) => f.score ?? NaN) : null,
  };
}
