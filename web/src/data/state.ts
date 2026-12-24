/**
 * Expands the sparse per-file history into the dense table the vertex shader reads: one 32-bit texel per file
 * and snapshot. Height, lit windows and fixes at any moment then cost two texel fetches and no CPU.
 *
 *   bits 0-15   height in centimetres, 0 = the file does not exist in this snapshot
 *   bits 16-23  share of windows that are lit, 0..255
 *   bits 24-31  bug-fix commits so far, saturating at 255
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
    let fixes = 0;
    for (let s = 0; s < S; s++) {
      light *= fade[s];
      if (t < timeEnd && time.snap[t] === s) {
        height = time.loc[t] === NONE ? 0 : Math.round(heightOf(time.loc[t]) * 100);
        // Without HEAT yet, a change of size is the only sign that somebody was here.
        if (!heat) light += 1;
        t++;
      }
      while (h < heatEnd && heat!.snap[h] === s) {
        light += heat!.commits[h];
        fixes += heat!.fixes[h];
        h++;
      }
      const lit = Math.round(MOST_LIT * (1 - Math.exp(-LIGHT_PER_COMMIT * light)) * 255);
      table[file * S + s] = (height | (lit << 16) | (Math.min(fixes, 255) << 24)) >>> 0;
    }
  }
}

export const heightAt = (texel: number): number => (texel & 0xffff) / 100;

/** Tallest building in metres for each district and snapshot, so that signs can follow a skyline without visiting files. */
export function districtTops(table: Uint32Array, district: Uint16Array, districts: number, snapshots: number): Float32Array {
  const tops = new Float32Array(districts * snapshots);
  district.forEach((k, file) => {
    for (let s = 0; s < snapshots; s++) tops[k * snapshots + s] = Math.max(tops[k * snapshots + s], heightAt(table[file * snapshots + s]));
  });
  return tops;
}

/** At most this many buildings burn at once, and this many over the whole history (one GPU instance each). */
export const MAX_FIRES = 24;
export const MAX_FIRE_CANDIDATES = 128;
/** Fewer fixes than this is ordinary life, not a fire. */
const MIN_FIXES = 3;

export interface Fires {
  files: Uint32Array;
  /** intensity[i * snapshots + s], 0..255. Zero when file i is not among the leaders at snapshot s. */
  intensity: Uint8Array;
}

/**
 * Which files burn, and when: at every snapshot the living files with the most bug fixes so far, never more
 * than 2% of the city. A tie that would exceed the limit burns nowhere, because picking among equals would be arbitrary.
 */
export function findFires(city: Pick<City, 'heat' | 'fileCount' | 'snapshotCount'>, table: Uint32Array): Fires {
  const { heat, fileCount: F, snapshotCount: S } = city;
  const limit = Math.min(MAX_FIRES, Math.max(3, Math.ceil(F * 0.02)));
  const prone: number[] = [];
  for (let file = 0; file < F; file++) {
    let total = 0;
    for (let h = heat.offsets[file]; h < heat.offsets[file + 1]; h++) total += heat.fixes[h];
    if (total >= MIN_FIXES) prone.push(file);
  }
  const fixes = new Uint32Array(prone.length);
  const cursor = Uint32Array.from(prone, (file) => heat.offsets[file]);
  const alive = new Uint32Array(prone.length);
  const flames = new Map<number, Uint8Array>();
  for (let s = 0; s < S; s++) {
    let count = 0;
    prone.forEach((file, i) => {
      while (cursor[i] < heat.offsets[file + 1] && heat.snap[cursor[i]] === s) fixes[i] += heat.fixes[cursor[i]++];
      if ((table[file * S + s] & 0xffff) > 0 && fixes[i] >= MIN_FIXES) alive[count++] = i;
    });
    const leaders = alive.subarray(0, count).sort((a, b) => fixes[b] - fixes[a] || a - b);
    const floor = count > limit ? fixes[leaders[limit]] : 0;
    const top = count > 0 ? fixes[leaders[0]] : 1;
    for (let r = 0; r < Math.min(limit, count) && fixes[leaders[r]] > floor; r++) {
      const file = prone[leaders[r]];
      let row = flames.get(file);
      if (!row) flames.set(file, (row = new Uint8Array(S)));
      row[s] = Math.round(255 * (0.4 + 0.6 * Math.sqrt(fixes[leaders[r]] / top)));
    }
  }
  const peak = (row: Uint8Array): number => row.reduce((a, b) => Math.max(a, b), 0) * S + row.reduce((n, v) => n + (v > 0 ? 1 : 0), 0);
  const chosen = [...flames].sort((a, b) => peak(b[1]) - peak(a[1]) || a[0] - b[0]).slice(0, MAX_FIRE_CANDIDATES);
  const intensity = new Uint8Array(Math.max(1, chosen.length) * S);
  chosen.forEach(([, row], i) => intensity.set(row, i * S));
  return { files: Uint32Array.from(chosen, ([file]) => file), intensity };
}

/** Smoke marks the files the model ranks highest: the same 20 its precision@20 is measured on. */
export const MAX_SMOKES = 20;

export interface Smokes { files: Uint32Array; strength: Float32Array }

export function findSmokes(city: Pick<City, 'prediction' | 'files' | 'fileCount'>): Smokes {
  const { prediction } = city;
  const ranked: number[] = [];
  if (prediction) {
    for (let i = 0; i < city.fileCount; i++) {
      if (!Number.isNaN(prediction[i]) && (city.files.flags[i] & 1) !== 0) ranked.push(i);
    }
    ranked.sort((a, b) => prediction[b] - prediction[a] || a - b);
    ranked.length = Math.min(ranked.length, MAX_SMOKES, Math.ceil(ranked.length * 0.15));
  }
  // The score may be a probability or a count (when a baseline ships), so only the rank is drawn.
  return { files: Uint32Array.from(ranked), strength: Float32Array.from(ranked, (_, r) => 1 - 0.5 * (r / Math.max(1, ranked.length))) };
}
