import type { App } from '../app/app';
import { languageName } from '../app/languages';
import type { CityModel } from '../app/model';
import { FACADES } from '../render/palette';
import { preferences } from '../app/storage';
import { effect } from '../app/signal';
import { h, replaceChildren, svg } from './dom';
import { icon } from './icons';

const MAX_WALLS = 5;

type Sample = 'footprint' | 'height' | 'windows' | 'fire' | 'smoke' | 'road' | 'tunnel';

const ENTRIES: [Sample, string, string][] = [
  ['footprint', 'Footprint', 'The largest size the file ever had'],
  ['height', 'Height', 'Lines at the date on the timeline'],
  ['windows', 'Lit windows', 'Recent commits'],
  ['fire', 'Fire', 'Among the files with the most bug fixes so far'],
  ['smoke', 'Smoke', 'Ranked most likely to need a fix within 6 months'],
  ['road', 'Road', 'Imports of the selected file in amber, files that import it in blue'],
  ['tunnel', 'Tunnel', 'Changes together with the selected file, with no import between them'],
];

/** The key to the map. Open on a first visit where there is room for it. */
export function createLegend(app: App, roomy: () => boolean): HTMLElement {
  const walls = h('ul', { class: 'legend__walls', 'aria-label': 'Wall colour by language' });
  const rows = ENTRIES.map(([sample, term, meaning]) => ({
    sample,
    row: h('div', { class: `legend__row legend__row--${sample}` }, draw(sample), h('dt', {}, term), h('dd', {}, meaning)),
  }));
  effect(() => {
    const model = app.model.value;
    if (!model) return;
    replaceChildren(walls, ...wallColours(model));
    for (const { sample, row } of rows) row.hidden = sample === 'smoke' && model.city.prediction === null;
  });
  const root = h(
    'aside',
    { class: 'legend', 'aria-label': 'Legend', hidden: true },
    h(
      'header',
      { class: 'legend__header' },
      h('h2', {}, 'Legend'),
      h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Close legend', onclick: () => (app.panel.value = null) }, icon('close')),
    ),
    h('dl', { class: 'legend__list' }, ...rows.map(({ row }) => row)),
    walls,
    h('p', { class: 'legend__note' }, 'Signs name folders. An empty plot is a file that does not exist at this date.'),
  );
  let greeted = preferences.get('legend') === 'seen';
  effect(() => {
    if (app.screen.value.kind !== 'exploring' || greeted) return;
    greeted = true;
    preferences.set('legend', 'seen');
    if (roomy()) app.panel.value = 'legend';
  });
  effect(() => {
    root.hidden = app.panel.value !== 'legend' || app.screen.value.kind !== 'exploring';
  });
  return root;
}

/** The languages with most files; the rest would only be told apart up close. */
function wallColours(model: CityModel): HTMLElement[] {
  const counts = new Map<number, number>();
  for (const lang of model.city.files.lang) counts.set(lang, (counts.get(lang) ?? 0) + 1);
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_WALLS)
    .map(([lang]) => h('li', {}, h('span', { class: 'legend__wall', style: `background:${FACADES[lang]?.color}` }), languageName(lang)));
}

function draw(sample: Sample): SVGSVGElement {
  const path = (d: string, name: string): SVGPathElement => svg('path', { d, class: name });
  const shapes: Record<Sample, SVGPathElement[]> = {
    footprint: [path('M4 20 20 12 36 20 20 28Z', 'ink-line'), path('M12 20 20 16 28 20 20 24Z', 'ink-fill')],
    height: [path('M13 28V8h9v20Z', 'ink-fill'), path('M30 28V8M27 11l3-3 3 3M27 25l3 3 3-3', 'ink-line')],
    windows: [path('M11 28V6h18v22Z', 'ink-fill'), path('M14 9h3v3h-3ZM23 9h3v3h-3ZM18.5 14.5h3v3h-3ZM14 20h3v3h-3Z', 'lamp-fill')],
    fire: [path('M20 5c1 5 7 8 7 14.5a7 7 0 0 1-14 0c0-3 1.5-5 3-6.5 0 2 1 3.5 2 4 0-5 .5-9 2-12Z', 'fire-fill')],
    smoke: [path('M13 29c-5-4 4-7 0-12s4-7 0-12M21 29c-5-4 4-7 0-12s4-7 0-12M29 29c-5-4 4-7 0-12s4-7 0-12', 'ink-line')],
    road: [path('M4 20C14 20 24 6 36 6', 'road-out-line'), path('M4 28C14 28 24 14 36 14', 'road-in-line')],
    tunnel: [path('M4 12h7c0 0 0 10 9 10s9-10 9-10h7', 'tunnel-line')],
  };
  return svg('svg', { class: 'legend__sample', viewBox: '0 0 40 32', 'aria-hidden': 'true' }, ...shapes[sample]);
}
