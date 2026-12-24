import type { App } from '../app/app';
import { languageName } from '../app/languages';
import { CouplingKind, type CityModel } from '../app/model';
import { effect } from '../app/signal';
import { findSmokes, isSource, MAX_FIRES, MAX_SMOKES, MIN_FIXES } from '../data/state';
import { FACADES } from '../render/palette';
import { h, replaceChildren, setText } from './dom';
import { icon } from './icons';
import { drawSample, type Sample } from './samples';

const MAX_LANGUAGES = 5;

interface Entry {
  sample: Sample;
  term: string;
  meaning: string | ((model: CityModel) => string);
  /** Left out of the legend of a city that has none. */
  isIn?(model: CityModel): boolean;
}

const ENTRIES: Entry[] = [
  { sample: 'footprint', term: 'Footprint', meaning: 'The largest size the file ever had' },
  { sample: 'height', term: 'Height', meaning: 'Lines in the file at the date on the timeline' },
  { sample: 'windows', term: 'Lit windows', meaning: 'Recent commits. They go dark when a file is left alone' },
  {
    sample: 'fire',
    term: 'Fire',
    meaning: `The tenth of the source files with the most bug fixes so far, ${MAX_FIRES} at most. Each has at least ${MIN_FIXES}. Tests never burn`,
    isIn: hasFires,
  },
  {
    sample: 'smoke',
    term: 'Smoke',
    meaning: ({ city }) =>
      `By a model’s score, a bug fix within 6 months of the last commit is more likely than not. ${MAX_SMOKES} files at most${
        city.meta.prediction?.withinTestedRange ? '' : '. Here it is a guess: the model was tested on busier repos'
      }`,
    isIn: ({ city }) => findSmokes(city).files.length > 0,
  },
  {
    sample: 'road',
    term: 'Road',
    meaning: 'Amber: what the selected file imports. Blue: what imports it',
    isIn: ({ city }) => city.imports.src.length > 0,
  },
  {
    sample: 'tunnel',
    term: 'Tunnel',
    meaning: 'Leads to files that often change with the selected one, with no direct import between them',
    isIn: ({ city }) => city.coupling.kind.includes(CouplingKind.Hidden),
  },
];

/** The key to the map. */
export function createLegend(app: App): HTMLElement {
  const languages = h('ul', { class: 'legend__lines', 'aria-label': 'Colour of the glowing lines, by language' });
  const rows = ENTRIES.map(({ sample, term, meaning, isIn }) => {
    const text = h('dd');
    return { meaning, isIn, text, row: h('div', { class: `legend__row legend__row--${sample}` }, drawSample(sample, 'legend__sample'), h('dt', {}, term), text) };
  });
  effect(() => {
    const model = app.model.value;
    if (!model || model.city.partial) return;
    replaceChildren(languages, ...lineColours(model));
    for (const { meaning, isIn, text, row } of rows) {
      row.hidden = isIn !== undefined && !isIn(model);
      setText(text, typeof meaning === 'string' ? meaning : meaning(model));
    }
  });
  const close = h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Close legend', onclick: () => (app.panel.value = null) }, icon('close'));
  const root = h(
    'aside',
    { class: 'legend glass scrolls', 'aria-label': 'Legend', hidden: true },
    h('header', { class: 'legend__header' }, h('h2', {}, 'Legend'), close),
    h('dl', { class: 'legend__list' }, ...rows.map(({ row }) => row)),
    h('div', { class: 'legend__languages' }, h('p', {}, 'The colour of the glowing lines on a building is its language:'), languages),
    h(
      'p',
      { class: 'legend__note' },
      'Signs name folders. An empty plot is a file that does not exist at this date. The shape of a building, the trees and the cars mean nothing: they are there for the look. On the timeline, bars above the line are file edits, bars below it are edits made by bug fixes.',
    ),
  );
  effect(() => {
    root.hidden = app.panel.value !== 'legend' || app.screen.value.kind !== 'exploring';
  });
  return root;
}

/** Whether some source file has enough fixes to burn, at any date. */
function hasFires(model: CityModel): boolean {
  const { files, fileCount } = model.city;
  for (let file = 0; file < fileCount; file++) {
    if (isSource(files, file) && model.activityUpTo(file, model.lastSnapshot).fixes >= MIN_FIXES) return true;
  }
  return false;
}

/** The languages with most files; the rest would only be told apart up close. */
function lineColours(model: CityModel): HTMLElement[] {
  const counts = new Map<number, number>();
  for (const lang of model.city.files.lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_LANGUAGES)
    .map(([lang]) => h('li', {}, h('span', { class: 'legend__line', style: `color:${FACADES[lang]?.line}` }), h('span', {}, languageName(lang))));
}
