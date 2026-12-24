// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import type { App } from '../../src/app/app';
import { CityModel } from '../../src/app/model';
import { signal } from '../../src/app/signal';
import { NONE } from '../../src/types';
import { h } from '../../src/ui/dom';
import { forecast } from '../../src/ui/forecast';
import { createInspector } from '../../src/ui/inspector';
import { createTabs } from '../../src/ui/tabs';
import { day, testCity } from './city';

describe('forecast', () => {
  const scores = [0.93, 0.5, 0.2, 0.03, NaN];
  const city = testCity({ times: [day('2020-01-01'), day('2020-07-01')], files: scores.map((_, i) => ({ path: `${i}.py` })) });
  const card = (file: number, prediction: Partial<NonNullable<typeof city.meta.prediction>> = {}, scored = scores): HTMLElement => {
    const meta = { ...city.meta, prediction: { ...city.meta.prediction!, ...prediction } };
    return forecast(new CityModel({ ...city, meta, prediction: Float32Array.from(scored) }), file, h('p'))!;
  };

  it.each([
    [0, 'Likely to need a fix', 'about 9 in 10', 9],
    [1, 'Likely to need a fix', 'about 5 in 10', 5],
    [2, 'May need a fix', 'about 2 in 10', 2],
    [3, 'Unlikely to need a fix', 'less than 1 in 20', 0],
  ])('says the same in words and in windows for file %i', (file, heading, chance, lit) => {
    const element = card(file);
    expect(element.querySelector('h3')?.textContent).toBe(heading);
    expect(element.querySelector('strong')?.textContent).toBe(chance);
    expect(element.querySelectorAll('.is-lit')).toHaveLength(lit);
    expect(element.textContent).toContain('of 4');
  });

  it('says when the repo is unlike those the model was tested on, and gives a reason where there is no score', () => {
    expect(card(0).textContent).not.toContain('A guess at best');
    expect(card(0, { withinTestedRange: false }).textContent).toContain('A guess at best');
    expect(card(4).textContent).toContain('No forecast for this file');
  });
});

describe('createTabs', () => {
  let tabs: ReturnType<typeof createTabs>;
  let buttons: HTMLButtonElement[];
  beforeEach(() => {
    tabs = createTabs('Links', ['Imports', 'Imported by', 'People'].map((name) => ({ name, panel: h('div') })));
    document.body.replaceChildren(tabs.list, ...tabs.panels);
    buttons = [...tabs.list.querySelectorAll('button')];
  });
  const open = (): number[] => tabs.panels.flatMap((panel, i) => (panel.hidden ? [] : [i]));

  it('shows one panel, and moves with the arrow keys', () => {
    expect(open()).toEqual([0]);
    buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(open()).toEqual([2]);
    expect(document.activeElement).toBe(buttons[2]);
    expect(buttons.map((b) => [b.getAttribute('aria-selected'), b.tabIndex])).toEqual([['false', -1], ['false', -1], ['true', 0]]);
    expect(tabs.panels[2].getAttribute('aria-labelledby')).toBe(buttons[2].id);
  });

  it('leaves an empty panel for the first with content, and stays where the visitor chose', () => {
    [0, 4, 2].forEach((n, i) => tabs.count(i, n));
    tabs.settle();
    expect(open()).toEqual([1]);
    buttons[2].click();
    tabs.settle();
    expect(open()).toEqual([2]);
    expect(buttons.map((b) => b.textContent)).toEqual(['Imports 0', 'Imported by 4', 'People 2']);
  });
});

describe('createInspector', () => {
  it('opens every file on a tab with content, whatever was looked at before', () => {
    const files = ['a.py', 'b.py', 'c.md'].map((path) => ({ path, authors: [['Ann', 1]] as [string, number][], ...(path === 'c.md' && { lang: 0 }) }));
    const model = new CityModel(testCity({ times: [day('2020-01-01'), day('2020-07-01')], files, imports: [[0, 1, 0, NONE]] }));
    const state = { model: signal<CityModel | null>(null), selected: signal<number | null>(null), snapshot: signal(1), side: signal('file'), clock: { time: signal(1) } };
    const root = createInspector(state as unknown as App);
    const tab = (file: number): string | undefined => {
      state.selected.value = file;
      return root.querySelector('.tab[aria-selected="true"]')?.textContent;
    };
    // Effects run again in another order after the city and the date have changed.
    state.model.value = model;
    expect(tab(2)).toBe('People 1');
    expect(tab(0)).toBe('Imports 1');
    state.snapshot.value = 0;
    expect(tab(1)).toBe('Imported by 1');
    expect(tab(2)).toBe('People 1');
    expect(tab(0)).toBe('Imports 1');
  });
});
