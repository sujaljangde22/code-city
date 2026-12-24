/**
 * Which shape each building gets. The kind of a file and its largest size narrow the choice, and its number picks among
 * what is left. Shapes are there for the look and measure nothing. They follow only from what never changes, so that no
 * building turns into another one while time moves.
 */
import type { City } from '../types';
import { FLOOR_HEIGHT, PARAPET } from './scale';

/** In the order of the constants in massing.glsl. */
export const enum Form { Twist, Fins, Egg, Garden, Wave, Cascade, Stack, Pods, Dome, Saucer, Portal, Gallery, Shell, Sail }
export const FORMS = 14;

// See `lang` and `flags` in docs/FORMAT.md.
const TEXT = 0;
const HTML = 13;
const CSS = 14;
const DOCS = 15;
const CONFIG = 16;
const TEST = 2;

/** Forms and how often each is drawn, relative to the others. A weight of 0 leaves one out. */
type Choice = readonly (readonly [form: Form, weight: number])[];

function choiceFor(floors: number, halfX: number, halfZ: number, lang: number, flags: number): Choice {
  const width = 2 * Math.min(halfX, halfZ);
  const long = Math.max(halfX, halfZ) / Math.min(halfX, halfZ);
  const slim = (floors * FLOOR_HEIGHT + PARAPET) / width;
  /** Round towers need a plot that is nearly square. */
  const square = long < 1.4;
  if (width < 4.6 || long > 3.4) return floors < 3 ? [[Form.Gallery, 1]] : [[Form.Gallery, 3], [Form.Stack, 2], [Form.Garden, 1]];

  if (lang === DOCS) {
    if (slim < 1.05 && long < 1.8) return [[Form.Dome, 5], [Form.Shell, 3], [Form.Cascade, floors > 2 ? 3 : 0]];
    return floors < 4 ? [[Form.Shell, 1], [Form.Gallery, 1]] : [[Form.Cascade, 5], [Form.Wave, 2], [Form.Garden, 2]];
  }
  if ((flags & TEST) !== 0) {
    if (floors < 3) return [[Form.Gallery, 3], [Form.Stack, 1], [Form.Shell, 1]];
    if (floors < 14) return [[Form.Pods, long < 1.9 ? 5 : 0], [Form.Stack, 2], [Form.Gallery, 2], [Form.Wave, 1.5], [Form.Garden, 1.5], [Form.Cascade, 1.5]];
    return [
      [Form.Pods, square ? 3 : 0], [Form.Twist, square ? 3 : 0], [Form.Egg, square ? 2 : 0],
      [Form.Wave, 2], [Form.Garden, 2], [Form.Fins, 2.5], [Form.Cascade, 2], [Form.Sail, 2],
    ];
  }
  if (lang === CONFIG || lang === TEXT) {
    if (floors >= 2 && floors <= 5 && square && slim > 0.55 && slim < 1.5) return [[Form.Saucer, 3], [Form.Stack, floors > 2 ? 3 : 0], [Form.Gallery, 3], [Form.Portal, 1]];
    return floors < 3 ? [[Form.Gallery, 4], [Form.Shell, 1]] : [[Form.Stack, 4], [Form.Portal, floors < 16 ? 3 : 0], [Form.Gallery, 2], [Form.Wave, 1]];
  }
  if ((lang === HTML || lang === CSS) && floors >= 3 && floors < 16) return [[Form.Portal, long < 1.9 ? 4 : 0], [Form.Wave, 3], [Form.Cascade, 2], [Form.Stack, 2]];

  if (floors < 3) return [[Form.Gallery, 5], [Form.Shell, 2], [Form.Wave, 2]];
  if (floors < 8) return [[Form.Gallery, 5], [Form.Cascade, floors > 4 ? 3 : 1], [Form.Garden, 3], [Form.Wave, 3], [Form.Stack, 2], [Form.Portal, 1]];
  if (floors < 22) {
    const slender = slim > 1.3;
    return [
      [Form.Garden, 4], [Form.Wave, 4], [Form.Fins, 3], [Form.Cascade, 4], [Form.Gallery, 2],
      [Form.Sail, slender ? 2 : 0], [Form.Twist, square && slender ? 3 : 0], [Form.Egg, square && slender ? 1.5 : 0],
    ];
  }
  return square
    ? [[Form.Twist, 5], [Form.Egg, 3.5], [Form.Fins, 4], [Form.Wave, 2.5], [Form.Garden, 2.5], [Form.Sail, 3]]
    : [[Form.Fins, 4], [Form.Sail, 4], [Form.Garden, 3], [Form.Cascade, 3], [Form.Wave, 2]];
}

/** 0..1, the same for a file on every machine. */
function chance(file: number): number {
  let h = Math.imul(file ^ 0x538453d7, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/** `floors` is the most the file ever has, `halfX` and `halfZ` half the sides of its plot. */
export function formOf(file: number, floors: number, halfX: number, halfZ: number, lang: number, flags: number): Form {
  const choice = choiceFor(floors, halfX, halfZ, lang, flags);
  let left = chance(file) * choice.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [form, weight] of choice) if ((left -= weight) < 0) return form;
  return choice[0][0];
}

/** The form of files `firstFile ..`, one for each of `peaks`, the tallest they ever stand in metres. `plots` are of all files. */
export function formsOf(peaks: Float32Array, plots: Float32Array, { lang, flags }: Pick<City['files'], 'lang' | 'flags'>, firstFile = 0): Uint8Array {
  return Uint8Array.from(peaks, (peak, row) => {
    const file = firstFile + row;
    const floors = Math.max(1, Math.round((peak - PARAPET) / FLOOR_HEIGHT));
    return formOf(file, floors, plots[file * 4 + 2], plots[file * 4 + 3], lang[file], flags[file]);
  });
}
