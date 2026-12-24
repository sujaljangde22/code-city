import { describe, expect, it } from 'vitest';
import { CityModel, CouplingKind } from '../../src/app/model';
import { day, TEST_SHA, testCity } from './city';

const model = new CityModel(
  testCity({
    times: [day('2018-11-02'), day('2018-12-30'), day('2020-02-01'), day('2020-06-01')],
    files: [
      { path: 'README.md', lang: 15, sizes: [[0, 5]], heat: [[0, 5, 1, 0]] },
      {
        path: 'src/app/core.py',
        sizes: [[0, 100], [2, 140]],
        heat: [[0, 100, 1, 0], [2, 60, 3, 2], [3, 9, 1, 1]],
        authors: [['Ada', 4], ['Grace', 1]],
        renames: [[0, 'core.py'], [1, 'lib/core.py'], [3, 'src/app/core.py']],
        score: 12,
      },
      { path: 'src/app/gone.py', sizes: [[1, 30], [3, null]], score: 3 },
      { path: 'src/app/later.py', sizes: [[2, 8]], score: 12 },
    ],
    imports: [[1, 2, 1, 2], [1, 3, 2, 3], [3, 1, 2, 3], [1, 3, 2, 3]],
    coupling: [[1, 2, 9, CouplingKind.Hidden], [0, 1, 20, CouplingKind.Unknown]],
  }),
);

describe('CityModel', () => {
  it('tells files apart that had the same path, the living one first', () => {
    const twice = new CityModel(
      testCity({
        times: [0, 86_400],
        files: [{ path: 'a.py', sizes: [[0, 9], [1, null]] }, { path: 'a.py', sizes: [[1, 7]] }, { path: 'b.py' }],
      }),
    );
    expect([0, 1, 2].map((file) => twice.nthOfPath(file))).toEqual([1, 0, 0]);
    expect([twice.findByPath('a.py'), twice.findByPath('a.py', 1), twice.findByPath('a.py', 9)]).toEqual([1, 0, 1]);
  });

  it('builds paths from directories, and follows renames through time', () => {
    expect(model.path(0)).toBe('README.md');
    expect([0, 1, 2, 3].map((s) => model.pathAt(1, s))).toEqual(['core.py', 'lib/core.py', 'lib/core.py', 'src/app/core.py']);
    expect(model.otherPaths(1, 3)).toEqual(['lib/core.py', 'core.py']);
    expect(model.otherPaths(1, 0)).toEqual(['src/app/core.py', 'lib/core.py']);
    expect(model.pathAt(2, 0)).toBe('src/app/gone.py');
  });

  it('finds files by current path first, then by a former one', () => {
    expect(model.findByPath('src/app/core.py')).toBe(1);
    expect(model.findByPath('lib/core.py')).toBe(1);
    expect(model.findByPath('nope.py')).toBeNull();
  });

  it('reads sizes as a step function with absence before the first entry and after deletion', () => {
    expect([0, 1, 2, 3].map((s) => model.sizeAt(1, s)?.loc)).toEqual([100, 100, 140, 140]);
    expect([0, 1, 2, 3].map((s) => model.sizeAt(2, s)?.loc)).toEqual([undefined, 30, 30, undefined]);
    expect(model.lifespan(2)).toEqual({ from: 1, to: 2 });
    expect(model.lifespan(3)).toEqual({ from: 2, to: 3 });
    expect([...model.sizeSeries(2)]).toEqual([NaN, 30, 30, NaN]);
  });

  it('counts the files that stand at a date, and never the deleted ones', () => {
    expect([0, 1, 2, 3].map((s) => model.standing(s))).toEqual([2, 3, 4, 3]);
    const back = new CityModel(testCity({ times: [0, 1, 2], files: [{ path: 'a.py', sizes: [[0, 9], [1, null], [2, 4]] }] }));
    expect([0, 1, 2].map((s) => back.standing(s))).toEqual([1, 0, 1]);
  });

  it('accumulates activity only up to the snapshot asked for', () => {
    expect(model.activityUpTo(1, 1)).toEqual({ commits: 1, churn: 100, fixes: 0 });
    expect(model.activityUpTo(1, 3)).toEqual({ commits: 5, churn: 169, fixes: 3 });
  });

  it('sums edits and fixes per snapshot over all files', () => {
    expect([...model.activity().edits]).toEqual([2, 0, 3, 1]);
    expect([...model.activity().fixes]).toEqual([0, 0, 2, 1]);
  });

  it('returns only imports in force at a snapshot, each file once', () => {
    expect(model.importsOf(1, 1)).toEqual([2]);
    expect(model.importsOf(1, 3)).toEqual([3]);
    expect(model.importersOf(1, 3)).toEqual([3]);
    expect(model.importersOf(1, 0)).toEqual([]);
  });

  it('lists couplings from either side, strongest first', () => {
    expect(model.couplings(1).map((c) => [c.file, c.together, c.kind])).toEqual([[0, 20, 2], [2, 9, 1]]);
    expect(model.couplings(2).map((c) => c.file)).toEqual([1]);
    expect(model.couplings(3)).toEqual([]);
  });

  it('ranks predictions among scored files and gives ties the same rank', () => {
    expect(model.prediction(0)).toBeNull();
    expect(model.prediction(1)).toMatchObject({ rank: 1, scored: 3 });
    expect(model.prediction(3)).toMatchObject({ rank: 1 });
    expect(model.prediction(2)).toMatchObject({ rank: 3 });
  });

  it('marks years at the first snapshot that falls in them', () => {
    expect(model.yearTicks()).toEqual([{ snapshot: 0, year: 2018 }, { snapshot: 2, year: 2020 }]);
  });

  it('maps dates to snapshots', () => {
    expect(model.snapshotAt(day('2017-01-01'))).toBe(0);
    expect(model.snapshotAt(day('2019-06-01'))).toBe(1);
    expect(model.snapshotAt(day('2030-01-01'))).toBe(3);
    expect(model.sha(2)).toBe(TEST_SHA);
  });
});
