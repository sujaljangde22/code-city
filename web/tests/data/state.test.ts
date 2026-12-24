import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeCity } from '../../bench/encode';
import { syntheticCity } from '../../bench/synthetic';
import { decodeCity } from '../../src/data/decode';
import { expandState, findFires, findSmokes, fireAt, heightAt, isSource, MAX_FIRES, MAX_SMOKES, smokeShown, stateShape } from '../../src/data/state';
import { heightOf } from '../../src/layout/scale';
import type { City } from '../../src/types';

const file = readFileSync(new URL('./full.ccty', import.meta.url));
const fixture = decodeCity(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
const expand = (city: City): Uint32Array => {
  const table = new Uint32Array(city.fileCount * city.snapshotCount);
  expandState(table, city.time, city.heat, city.snapshots.time);
  return table;
};

describe('expandState', () => {
  const table = expand(fixture);
  const row = (i: number): number[] => [...table.subarray(i * 3, i * 3 + 3)];

  it('holds a size until it changes, and marks files that are not there', () => {
    expect(row(0).map(heightAt)).toEqual([40, 40, 40].map((loc) => Math.round(heightOf(loc) * 100) / 100));
    expect(row(1).map(heightAt).map((h) => h > 0)).toEqual([true, true, true]);
    expect(row(2).map(heightAt)[1]).toBe(0); // deleted at snapshot 1
    expect(row(3).map(heightAt).slice(0, 2)).toEqual([0, 0]); // born at snapshot 2
    expect(heightAt(row(4)[1])).toBeCloseTo(heightOf(0)); // an empty file still stands
  });

  it('lets lights go out', () => {
    const lit = row(1).map((t) => (t >>> 16) & 0xff);
    expect(lit[1]).toBeGreaterThan(lit[2]); // 4 commits, then 2 after a long pause
    expect(row(0).map((t) => (t >>> 16) & 0xff)).toEqual([0, 0, 0]);
  });

  it('gives the same rows for one streamed district', () => {
    const city = syntheticCity({ files: 300, snapshots: 30 });
    const whole = new Uint32Array(300 * 30);
    expandState(whole, city.time, null, city.snapshots.time);
    const k = 2;
    const first = city.districts.firstFile[k];
    const count = city.districts.fileCount[k];
    const start = city.time.offsets[first];
    const end = city.time.offsets[first + count];
    const part = new Uint32Array(300 * 30);
    expandState(part, {
      offsets: city.time.offsets.slice(first, first + count + 1).map((o) => o - start),
      snap: city.time.snap.slice(start, end), loc: city.time.loc.slice(start, end),
      complexity: city.time.complexity.slice(start, end), functions: city.time.functions.slice(start, end),
    }, null, city.snapshots.time, first);
    expect(part.subarray(first * 30, (first + count) * 30)).toEqual(whole.subarray(first * 30, (first + count) * 30));
  });
});

describe('the state texture', () => {
  it('fits the smallest texture WebGL2 guarantees, for the largest city', () => {
    const { width, height } = stateShape(20_000, 120);
    expect(width).toBeLessThanOrEqual(2048);
    expect(height).toBeLessThanOrEqual(2048);
  });
});

/** Source files, tests, a changelog and what else a repository holds, all standing for three snapshots. */
function town(rows: { lang: number; test?: boolean; fixes?: [number, number, number]; score?: number; dead?: boolean }[]) {
  const S = 3;
  const heat = rows.map((r) => r.fixes ?? [0, 0, 0]);
  const table = new Uint32Array(rows.length * S).fill(1000);
  rows.forEach((r, i) => r.dead && (table[i * S + 2] = 0));
  const offsets = Uint32Array.from({ length: rows.length + 1 }, (_, i) => i * S);
  const city = {
    fileCount: rows.length,
    snapshotCount: S,
    files: {
      lang: Uint8Array.from(rows, (r) => r.lang),
      flags: Uint8Array.from(rows, (r) => (r.dead ? 0 : 1) | (r.test ? 2 : 0)),
    } as City['files'],
    heat: {
      offsets, snap: Uint8Array.from(rows.flatMap(() => [0, 1, 2])), churn: new Uint32Array(rows.length * S),
      commits: new Uint16Array(rows.length * S), fixes: Uint16Array.from(heat.flat()),
    },
    prediction: Float32Array.from(rows, (r) => r.score ?? NaN),
  };
  const fires = findFires(city, table);
  const burning = (s: number): number[] => [...table.keys()].filter((i) => i % S === s && fireAt(table[i]) > 0).map((i) => (i - s) / S);
  return { city, fires, burning, heat: (file: number, s: number): number => fireAt(table[file * S + s]) };
}
const quiet = Array.from({ length: 20 }, () => ({ lang: 1 }));

describe('fire', () => {
  it('burns source code, never tests, changelogs or anything else that fixes merely touch', () => {
    const { fires, burning } = town([
      { lang: 15, fixes: [90, 90, 90] }, { lang: 1, test: true, fixes: [50, 50, 50] }, { lang: 16, fixes: [40, 0, 0] },
      { lang: 1, fixes: [3, 1, 1] }, ...quiet,
    ]);
    expect([...fires]).toEqual([3]);
    expect(burning(2)).toEqual([3]);
    expect(town([{ lang: 15, fixes: [90, 0, 0] }, { lang: 1, test: true, fixes: [9, 0, 0] }]).fires).toHaveLength(0);
  });

  it('counts fixes so far, needs three, and stops when the file is gone', () => {
    const { burning, heat } = town([{ lang: 3, fixes: [2, 1, 9], dead: true }, { lang: 5, fixes: [0, 0, 2] }, ...quiet]);
    expect([burning(0), burning(1), burning(2)]).toEqual([[], [0], []]);
    expect(heat(0, 1)).toBe(1);
  });

  it('is the tenth of living source files with most fixes, and a tie at the limit burns nowhere', () => {
    const rows = [9, 8, 7, 7].map((n) => ({ lang: 2, fixes: [n, 0, 0] as [number, number, number] }));
    expect(town([...rows, ...quiet.slice(0, 16)]).burning(0)).toEqual([0, 1]); // 2 of 20
    expect(town([...rows, ...quiet]).burning(0)).toEqual([0, 1]); // 3 of 24, but the third is a tie
  });

  it('never exceeds its limit in a large city, and always takes the leaders', () => {
    const city = syntheticCity({ files: 2000, snapshots: 40, seed: 3 });
    const table = expand(city);
    findFires(city, table);
    const fixesAt = (f: number, s: number): number => {
      let sum = 0;
      for (let h = city.heat.offsets[f]; h < city.heat.offsets[f + 1] && city.heat.snap[h] <= s; h++) sum += city.heat.fixes[h];
      return sum;
    };
    for (const s of [5, 20, 39]) {
      const files = Array.from({ length: 2000 }, (_, f) => f);
      const burning = new Set(files.filter((f) => fireAt(table[f * 40 + s]) > 0));
      expect(burning.size).toBeLessThanOrEqual(MAX_FIRES);
      const weakest = Math.min(...[...burning].map((f) => fixesAt(f, s)));
      for (const f of files) {
        if (heightAt(table[f * 40 + s]) > 0 && isSource(city.files, f) && fixesAt(f, s) > weakest) expect(burning).toContain(f);
      }
    }
  });
});

describe('smoke', () => {
  it('marks source files with a fix more likely than not, as strongly as the score says', () => {
    const { city } = town([
      { lang: 1, score: 0.84 }, { lang: 1, score: 0.49 }, { lang: 4, score: 0.5 }, { lang: 1 }, { lang: 1, score: 0.9, dead: true },
      { lang: 15, score: 0.9 }, { lang: 1, test: true, score: 0.9 },
    ]);
    const smokes = findSmokes(city);
    expect([...smokes.files]).toEqual([0, 2]);
    expect(smokes.strength[0]).toBeCloseTo(0.84);
    expect(smokes.strength[1]).toBeCloseTo(0.5);
  });

  it('leaves a quiet project alone, and a city without a prediction', () => {
    const { city } = town([0.1, 0.04, 0.03, 0.02].map((score) => ({ lang: 2, score })));
    expect(findSmokes(city).files).toHaveLength(0);
    expect(findSmokes({ ...city, prediction: null }).files).toHaveLength(0);
  });

  it('marks no more than the 20 files its precision was measured on, the highest first', () => {
    const { city } = town(Array.from({ length: 40 }, (_, i) => ({ lang: 1, score: 0.5 + i / 100 })));
    const { files } = findSmokes(city);
    expect([...files]).toEqual(Array.from({ length: MAX_SMOKES }, (_, r) => 39 - r));
  });

  it('belongs to the last snapshot', () => {
    expect([0, 60, 118, 118.5].map((t) => smokeShown(t, 120))).toEqual([0, 0, 0, 0]);
    expect(smokeShown(118.8, 120)).toBeGreaterThan(0);
    expect(smokeShown(119, 120)).toBe(1);
    expect(smokeShown(0, 1)).toBe(1);
  });
});

describe('the benchmark encoder', () => {
  it('round-trips through the real decoder', () => {
    const city = syntheticCity({ files: 120, snapshots: 12 });
    const back = decodeCity(encodeCity(city));
    expect(back.strings).toEqual(city.strings);
    expect(back.time).toEqual(city.time);
    expect(back.coupling).toEqual(city.coupling);
    expect(back.meta).toEqual(city.meta);
  });
});
