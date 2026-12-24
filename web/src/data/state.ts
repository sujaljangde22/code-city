/**
 * Expands the sparse per-file history into the dense table the vertex shader reads: one 32-bit texel per file
 * and snapshot. Height, lit windows and fixes at any moment then cost two texel fetches and no CPU.
 *
 *   bits 0-15   height in centimetres, 0 = the file does not exist in this snapshot
 *   bits 16-23  share of windows that are lit, 0..255
 *   bits 24-31  how fiercely it burns, 0 = not at all (filled in by `findFires`)
 */
import { NONE, type City } from '../types';
import { heightOf } from '../layout/scale';

export const STATE_TEXTURE_WIDTH = 2048;

/** Texel grid: each file owns `snapshots` texels in a row, `filesPerRow` files share a row. */
export interface StateShape { width: number; height: number; filesPerRow: number; snapshots: number }

export function stateShape(files: number, snapshots: number): StateShape {
  const filesPerRow = Math.floor(STATE_TEXTURE_WIDTH / snapshots);
  return { width: filesPerRow * snapshots, height: Math.max(1, Math.ceil(files / filesPerRow)), filesPerRow, snapshots };
}

const DAY = 86_400;
/** A commit's light halves over a tenth of the project's life, between 3 days and half a year. */
export function lightHalfLife(times: Uint32Array): number {
  const life = times[times.length - 1] - times[0];
  return Math.min(180 * DAY, Math.max(3 * DAY, life / 10));
}
/** One commit today lights 24% of the windows, three 51%, and the busiest file never more than 70%. */
const LIGHT_PER_COMMIT = 0.42;
const MOST_LIT = 0.7;

type TimeRows = City['time'];
type HeatRows = City['heat'];

/** Fill `table` rows for files `firstFile .. firstFile + rows - 1`. `heat` is null while a city is still streaming. */
export function expandState(
  table: Uint32Array,
  time: TimeRows,
  heat: HeatRows | null,
  times: Uint32Array,
  firstFile = 0,
): void {
  const S = times.length;
  const halfLife = lightHalfLife(times);
  const fade = new Float64Array(S);
  for (let s = 1; s < S; s++) fade[s] = Math.pow(0.5, Math.max(0, times[s] - times[s - 1]) / halfLife);

  for (let row = 0; row + 1 < time.offsets.length; row++) {
    const file = firstFile + row;
    let t = time.offsets[row];
    const timeEnd = time.offsets[row + 1];
    let h = heat ? heat.offsets[file] : 0;
    const heatEnd = heat ? heat.offsets[file + 1] : 0;
    let height = 0;
    let light = 0;
    for (let s = 0; s < S; s++) {
      light *= fade[s];
      if (t < timeEnd && time.snap[t] === s) {
        height = time.loc[t] === NONE ? 0 : Math.round(heightOf(time.loc[t]) * 100);
        // Without HEAT yet, a change of size is the only sign that somebody was here.
        if (!heat) light += 1;
        t++;
      }
      while (h < heatEnd && heat!.snap[h] === s) light += heat!.commits[h++];
      const lit = Math.round(MOST_LIT * (1 - Math.exp(-LIGHT_PER_COMMIT * light)) * 255);
      table[file * S + s] = height | (lit << 16);
    }
  }
}

export const heightAt = (texel: number): number => (texel & 0xffff) / 100;

/**
 * Tallest building in metres for each district and snapshot, so that signs can follow a skyline without visiting files.
 * Only files that pass `counts` do.
 */
export function districtTops(
  table: Uint32Array, district: Uint16Array, districts: number, snapshots: number, counts: (row: number) => boolean = () => true,
): Float32Array {
  const tops = new Float32Array(districts * snapshots);
  district.forEach((k, row) => {
    if (!counts(row)) return;
    for (let s = 0; s < snapshots; s++) tops[k * snapshots + s] = Math.max(tops[k * snapshots + s], heightAt(table[row * snapshots + s]));
  });
  return tops;
}

/** The tallest each file of `table` ever stands, in metres. */
export function peaksOf(table: Uint32Array, files: number, snapshots: number): Float32Array {
  const peaks = new Float32Array(files);
  for (let file = 0; file < files; file++) {
    let peak = 0;
    for (let i = file * snapshots; i < (file + 1) * snapshots; i++) peak = Math.max(peak, table[i] & 0xffff);
    peaks[file] = peak / 100;
  }
  return peaks;
}

/**
 * Source code as the predictor sees it: a language the engine parses, and not a test. Fire and smoke both keep to it,
 * because a changelog or a test file that every fix commit touches is not where the bugs were.
 */
export function isSource(files: Pick<City['files'], 'lang' | 'flags'>, file: number): boolean {
  return files.lang[file] >= FIRST_PARSED && files.lang[file] <= LAST_PARSED && (files.flags[file] & TEST) === 0;
}
const FIRST_PARSED = 1;
const LAST_PARSED = 5;
const ALIVE = 1;
const TEST = 2;

/** Fire: at every snapshot, the tenth of the living source files with the most bug fixes so far, ... */
export const BURNING_SHARE = 0.1;
/** ... never more than this many at once ... */
export const MAX_FIRES = 24;
/** ... and none with fewer fixes than this, which is ordinary life. */
export const MIN_FIXES = 3;
/** Over the whole history, one GPU instance each. */
export const MAX_FIRE_CANDIDATES = 128;

/**
 * Finds what burns, and writes how fiercely into `table`. A tie that would exceed the limit burns nowhere, because
 * picking among equals would be arbitrary. Returns the files that burn at some time.
 */
export function findFires(city: Pick<City, 'files' | 'heat' | 'fileCount' | 'snapshotCount'>, table: Uint32Array): Uint32Array {
  const { files, heat, fileCount: F, snapshotCount: S } = city;
  const source: number[] = [];
  for (let file = 0; file < F; file++) if (isSource(files, file)) source.push(file);
  const fixes = new Uint32Array(source.length);
  const cursor = Uint32Array.from(source, (file) => heat.offsets[file]);
  const prone = new Uint32Array(source.length);
  const flames = new Map<number, Uint8Array>();
  for (let s = 0; s < S; s++) {
    let living = 0;
    let count = 0;
    source.forEach((file, i) => {
      while (cursor[i] < heat.offsets[file + 1] && heat.snap[cursor[i]] === s) fixes[i] += heat.fixes[cursor[i]++];
      if ((table[file * S + s] & 0xffff) === 0) return;
      living++;
      if (fixes[i] >= MIN_FIXES) prone[count++] = i;
    });
    const limit = Math.min(MAX_FIRES, Math.ceil(living * BURNING_SHARE));
    const leaders = prone.subarray(0, count).sort((a, b) => fixes[b] - fixes[a] || a - b);
    const floor = count > limit ? fixes[leaders[limit]] : 0;
    for (let r = 0; r < Math.min(limit, count) && fixes[leaders[r]] > floor; r++) {
      const file = source[leaders[r]];
      let row = flames.get(file);
      if (!row) flames.set(file, (row = new Uint8Array(S)));
      row[s] = Math.round(255 * (0.4 + 0.6 * Math.sqrt(fixes[leaders[r]] / fixes[leaders[0]])));
    }
  }
  const peak = (row: Uint8Array): number => row.reduce((a, b) => Math.max(a, b), 0) * S + row.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
  const chosen = [...flames].sort((a, b) => peak(b[1]) - peak(a[1]) || a[0] - b[0]).slice(0, MAX_FIRE_CANDIDATES);
  for (const [file, row] of chosen) for (let s = 0; s < S; s++) table[file * S + s] = (table[file * S + s] | (row[s] << 24)) >>> 0;
  return Uint32Array.from(chosen, ([file]) => file);
}

/** 0 = not burning, 1 = the fiercest fire of its time. */
export const fireAt = (texel: number): number => (texel >>> 24) / 255;

/** Smoke: the files the model ranks highest, as many as its precision@20 is measured on, ... */
export const MAX_SMOKES = 20;
/**
 * ... but only where the score says that a bug fix within the horizon is more likely than not. The score is roughly a
 * probability, and a cautious one: on repositories the model never saw, 62 % of the files scored 0.5 to 0.6 got a fix,
 * and 5 % of those below 0.1 (test.calibration in docs/benchmarks/ml.json). Without the limit, a quiet project would
 * smoke for files the model itself expects to stay quiet.
 */
export const SMOKE_THRESHOLD = 0.5;

/** `strength` is the score itself. */
export interface Smokes { files: Uint32Array; strength: Float32Array }

export function findSmokes(city: Pick<City, 'prediction' | 'files' | 'fileCount'>): Smokes {
  const { prediction, files } = city;
  const ranked: number[] = [];
  if (prediction) {
    for (let i = 0; i < city.fileCount; i++) {
      // NaN, "not scored", fails the comparison.
      if (prediction[i] >= SMOKE_THRESHOLD && (files.flags[i] & ALIVE) !== 0 && isSource(files, i)) ranked.push(i);
    }
    ranked.sort((a, b) => prediction[b] - prediction[a] || a - b);
    ranked.length = Math.min(ranked.length, MAX_SMOKES);
  }
  return { files: Uint32Array.from(ranked), strength: Float32Array.from(ranked, (file) => Math.min(1, prediction![file])) };
}

/**
 * How much of the smoke shows at a moment. Predictions are made at the last snapshot and say nothing about earlier ones,
 * so the air is clear at every other snapshot, and smoke only forms while the last half-step to the present plays.
 */
export function smokeShown(time: number, snapshots: number): number {
  const t = Math.min(1, Math.max(0, (time - (snapshots - 1.5)) / 0.5));
  return t * t * (3 - 2 * t);
}
