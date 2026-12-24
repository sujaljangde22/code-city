import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeCity } from '../../bench/encode';
import { syntheticCity } from '../../bench/synthetic';
import { decodeCity } from '../../src/data/decode';
import { expandState, findFires, findSmokes, heightAt, MAX_FIRES, stateShape } from '../../src/data/state';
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

  it('accumulates fixes and lets lights go out', () => {
    expect(row(1).map((t) => t >>> 24)).toEqual([0, 1, 3]);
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

describe('fires and smoke', () => {
  const city = syntheticCity({ files: 2000, snapshots: 40, seed: 3 });
  const table = expand(city);
  const fires = findFires(city, table);
  const fixesAt = (f: number, s: number): number => {
    let sum = 0;
    for (let h = city.heat.offsets[f]; h < city.heat.offsets[f + 1] && city.heat.snap[h] <= s; h++) sum += city.heat.fixes[h];
    return sum;
  };

  it('burns only the living leaders by real fixes, at every snapshot', () => {
    for (const s of [5, 20, 39]) {
      const burning = [...fires.files].filter((_, i) => fires.intensity[i * 40 + s] > 0);
      expect(burning.length).toBeLessThanOrEqual(MAX_FIRES);
      const weakest = Math.min(...burning.map((f) => fixesAt(f, s)));
      for (const f of burning) expect(heightAt(table[f * 40 + s])).toBeGreaterThan(0);
      for (let f = 0; f < 2000; f++) {
        if (heightAt(table[f * 40 + s]) > 0 && fixesAt(f, s) > weakest) expect(burning).toContain(f);
      }
    }
  });

  it('smokes the top of the ranking, and nothing without a prediction', () => {
    const smokes = findSmokes(city);
    expect(smokes.files).toHaveLength(20);
    expect(smokes.strength[0]).toBe(1);
    expect(city.prediction![smokes.files[0]]).toBe(Math.max(...city.prediction!.filter((v) => !Number.isNaN(v))));
    expect(findSmokes({ ...city, prediction: null }).files).toHaveLength(0);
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
