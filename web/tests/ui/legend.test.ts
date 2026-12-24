// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { App } from '../../src/app/app';
import { CouplingKind, CityModel } from '../../src/app/model';
import { signal } from '../../src/app/signal';
import { FACADES } from '../../src/render/palette';
import { createLegend } from '../../src/ui/legend';
import type { City } from '../../src/types';
import { testCity, type TestCity } from './city';

const TEST_FILE = 3;
const make = (rows: Partial<TestCity> = {}): City => testCity({ times: [0], files: [{ path: 'a.py' }, { path: 'b.py' }], ...rows });

/** The entries that depend on the city, by name. */
function shown(city: City): string[] {
  const legend = createLegend({ model: signal(new CityModel(city)), screen: signal({ kind: 'exploring' }), panel: signal(null) } as unknown as App);
  return ['fire', 'smoke', 'road', 'tunnel'].filter((entry) => !legend.querySelector<HTMLElement>(`.legend__row--${entry}`)!.hidden);
}

describe('the legend', () => {
  it('leaves out what a city has none of', () => {
    expect(shown(make())).toEqual([]);
    expect(shown(make({ imports: [[0, 1, 0, 0]] }))).toEqual(['road']);
    expect(shown(make({ coupling: [[0, 1, 9, CouplingKind.Hidden]] }))).toEqual(['tunnel']);
    expect(shown(make({ coupling: [[0, 1, 9, CouplingKind.Unknown]] }))).toEqual([]);
  });

  it('shows the light of the most common languages', () => {
    const files = ['a.py', 'b.py', 'c.ts'].map((path) => ({ path }));
    const city = make({ files });
    city.files.lang.set([1, 1, 3]);
    const legend = createLegend({ model: signal(new CityModel(city)), screen: signal({ kind: 'exploring' }), panel: signal(null) } as unknown as App);
    const lines = [...legend.querySelectorAll<HTMLElement>('.legend__lines li')];
    expect(lines.map((line) => line.textContent)).toEqual(['Python', 'TypeScript']);
    expect(lines.map((line) => line.querySelector<HTMLElement>('.legend__line')!.style.color)).toEqual([FACADES[1].line, FACADES[3].line]);
    expect(legend.textContent).toContain('mean nothing');
  });

  it('explains fire only where a source file has enough fixes', () => {
    const fixes = (n: number): City => make({ files: [{ path: 'a.py', heat: [[0, 1, n, n]] }] });
    expect(shown(fixes(2))).toEqual([]);
    expect(shown(fixes(9))).toEqual(['fire']);
    const tests = fixes(9);
    tests.files.flags[0] = TEST_FILE;
    expect(shown(tests)).toEqual([]);
  });

  it('explains smoke only where the score is high enough to be shown', () => {
    expect(shown(make({ files: [{ path: 'a.py', score: 0.9 }] }))).toEqual(['smoke']);
    expect(shown(make({ files: [{ path: 'a.py', score: 0.01 }] }))).toEqual([]);
  });
});
