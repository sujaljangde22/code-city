/**
 * How facts about a file become metres. One unit is one metre and a person's eyes are at 1.7.
 *
 * Both scales are sub-linear, because file sizes span five orders of magnitude and a linear city would be
 * one tower in a field of kerbstones. They are monotone, so "bigger" always means bigger.
 */

export const FLOOR_HEIGHT = 3.2;
export const PARAPET = 0.8;
export const MAX_FLOORS = 180;

/** Ground a building covers, from the file's largest size ever: 5 KB gives about 15 x 15 m, 100 KB 34 x 34 m. */
export function footprintArea(maxBytes: number): number {
  return Math.max(MIN_FOOTPRINT, 26 * Math.pow(maxBytes / 100, 0.55));
}
export const MIN_FOOTPRINT = 36;

/** Whole floors, so that rows of windows are never cut: 10 lines give 2 floors, 200 give 8, 1000 give 23. */
export function floorsOf(loc: number): number {
  return Math.min(MAX_FLOORS, Math.round(1 + Math.pow(loc / 12, 0.7)));
}

/** Height in metres of a file with `loc` lines. An empty file is still one floor: it exists. */
export function heightOf(loc: number): number {
  return floorsOf(loc) * FLOOR_HEIGHT + PARAPET;
}
