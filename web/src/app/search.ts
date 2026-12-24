import type { CityModel } from './model';

export interface SearchHit {
  file: number;
  /** The earlier path that matched, when the current one does not. */
  former: string | null;
}

interface Entry { file: number; path: string; name: number; former: boolean; text: string }

/**
 * Every word of the query has to appear in the path. Matches in the file name rank above matches in
 * a directory, starts of words above middles, and short paths above long ones.
 */
export function createSearch(model: CityModel): (query: string) => SearchHit[] {
  const entries: Entry[] = [];
  const { files } = model.city;
  for (let file = 0; file < model.city.fileCount; file++) {
    const add = (path: string, former: boolean): void => {
      entries.push({ file, path, former, name: path.lastIndexOf('/') + 1, text: path.toLowerCase() });
    };
    add(model.path(file), false);
    for (const path of model.otherPaths(file, model.lastSnapshot)) add(path, true);
  }
  const largest = Array.from({ length: model.city.fileCount }, (_, file) => file)
    .filter((file) => (files.flags[file] & 1) !== 0)
    .sort((a, b) => files.maxBytes[b] - files.maxBytes[a])
    .slice(0, 12)
    .map((file) => ({ file, former: null }));

  return (query) => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return largest;
    const best = new Map<number, { entry: Entry; score: number }>();
    for (const entry of entries) {
      const score = rate(entry, words);
      if (score === null) continue;
      const known = best.get(entry.file);
      if (!known || score > known.score) best.set(entry.file, { entry, score });
    }
    return [...best.values()]
      .sort((a, b) => b.score - a.score || (a.entry.path < b.entry.path ? -1 : 1))
      .map(({ entry }) => ({ file: entry.file, former: entry.former ? entry.path : null }));
  };
}

function rate({ text, name, former }: Entry, words: string[]): number | null {
  let score = former ? -40 : 0;
  for (const word of words) {
    const inName = text.indexOf(word, name);
    const at = inName >= 0 ? inName : text.indexOf(word);
    if (at < 0) return null;
    if (inName >= 0) score += 100;
    if (at === name) score += 60;
    else if (at === 0 || /[^a-z0-9]/.test(text[at - 1])) score += 30;
    const end = text[at + word.length];
    if (end === undefined || end === '.' || end === '/') score += 20;
  }
  return score - text.length / 10;
}
