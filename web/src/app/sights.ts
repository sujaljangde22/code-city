import { isSource } from '../data/state';
import { CouplingKind, type CityModel } from './model';

/** A file worth a visit, and why. A file that wins twice is listed once. */
export type Sight =
  | { kind: 'fixed'; file: number; fixes: number; alsoLikely: boolean }
  | { kind: 'likely'; file: number; scored: number }
  | { kind: 'tallest'; file: number; lines: number }
  | { kind: 'coupled'; file: number; partner: number; together: number };

/** The extremes of a city at its last commit. Only what the city really has is listed. */
export function findSights(model: CityModel): Sight[] {
  const { city, lastSnapshot } = model;
  let fixed = { file: -1, fixes: 0 };
  let tallest = { file: -1, lines: 0 };
  let likely: number | null = null;
  const tested = city.meta.prediction?.withinTestedRange === true;
  for (let file = 0; file < city.fileCount; file++) {
    const size = model.sizeAt(file, lastSnapshot);
    if (!size) continue;
    if (size.loc > tallest.lines) tallest = { file, lines: size.loc };
    if (!isSource(city.files, file)) continue;
    const { fixes } = model.activityUpTo(file, lastSnapshot);
    if (fixes > fixed.fixes) fixed = { file, fixes };
    if (tested && model.prediction(file)?.rank === 1) likely ??= file;
  }

  const { a, b, together, kind } = city.coupling;
  let pair = -1;
  for (let i = 0; i < kind.length; i++) {
    const ends = [a[i], b[i]];
    if (kind[i] !== CouplingKind.Hidden || !ends.every((file) => isSource(city.files, file) && model.sizeAt(file, lastSnapshot))) continue;
    if (pair < 0 || together[i] > together[pair]) pair = i;
  }

  const sights: Sight[] = [];
  if (tallest.file >= 0) sights.push({ kind: 'tallest', ...tallest });
  if (fixed.file >= 0) sights.push({ kind: 'fixed', ...fixed, alsoLikely: likely === fixed.file });
  if (likely !== null && likely !== fixed.file) sights.push({ kind: 'likely', file: likely, scored: model.prediction(likely)!.scored });
  if (pair >= 0) sights.push({ kind: 'coupled', file: a[pair], partner: b[pair], together: together[pair] });
  return sights;
}
