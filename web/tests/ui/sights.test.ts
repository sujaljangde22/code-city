import { describe, expect, it } from 'vitest';
import { CityModel, CouplingKind } from '../../src/app/model';
import { findSights } from '../../src/app/sights';
import { testCity, type TestFile } from './city';

const files: TestFile[] = [
  { path: 'busy.py', sizes: [[0, 50]], heat: [[0, 1, 9, 7]], score: 0.4 },
  { path: 'gone.py', sizes: [[0, 900], [1, null]], heat: [[0, 1, 9, 9]] },
  { path: 'risky.py', sizes: [[0, 40]], score: 0.9 },
  { path: 'test_busy.py', sizes: [[0, 500]], heat: [[0, 1, 20, 20]] },
];
const city = () => {
  const made = testCity({ times: [0, 86_400], files, coupling: [[0, 3, 30, CouplingKind.Hidden], [0, 2, 8, CouplingKind.Hidden]] });
  made.files.flags[3] |= 2;
  return made;
};

describe('findSights', () => {
  it('names living files, and leaves tests out of everything but size', () => {
    expect(findSights(new CityModel(city()))).toEqual([
      { kind: 'tallest', file: 3, lines: 500 },
      { kind: 'fixed', file: 0, fixes: 7, alsoLikely: false },
      { kind: 'likely', file: 2, scored: 2 },
      { kind: 'coupled', file: 0, partner: 2, together: 8 },
    ]);
  });

  it('does not recommend a prediction the model was not tested for', () => {
    const quiet = city();
    quiet.meta.prediction!.withinTestedRange = false;
    expect(findSights(new CityModel(quiet)).map(({ kind }) => kind)).not.toContain('likely');
  });

  it('lists a file that wins twice once', () => {
    const same = city();
    same.prediction![0] = 0.95;
    const sights = findSights(new CityModel(same));
    expect(sights.map(({ kind }) => kind)).toEqual(['tallest', 'fixed', 'coupled']);
    expect(sights[1]).toMatchObject({ alsoLikely: true });
  });
});
