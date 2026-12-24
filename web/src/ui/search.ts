import type { App } from '../app/app';
import { createSearch as createIndex, type SearchHit } from '../app/search';
import { formatInt } from '../app/format';
import type { CityModel } from '../app/model';
import { effect } from '../app/signal';
import { h, replaceChildren, setAttribute, setText } from './dom';
import { bindDialog } from './dialog';
import { icon } from './icons';

const MAX_RESULTS = 50;

/** Jump to a file by any part of its path. A combobox: focus stays in the input, arrows move the choice. */
export function createSearch(app: App): HTMLElement {
  const input = h('input', {
    class: 'search__input',
    type: 'text',
    role: 'combobox',
    placeholder: 'Part of a path, like routes test',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    'aria-label': 'Find a file by path',
    'aria-expanded': 'true',
    'aria-controls': 'search-results',
    'aria-autocomplete': 'list',
  });
  const results = h('ul', { class: 'search__results scrolls', id: 'search-results', role: 'listbox', 'aria-label': 'Files' });
  const count = h('p', { class: 'search__count', role: 'status' });
  const dialog = h(
    'dialog',
    { class: 'search glass', 'aria-label': 'Find a file' },
    h('div', { class: 'search__bar' }, icon('search'), input, h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Close search', onclick: () => (app.panel.value = null) }, icon('close'))),
    results,
    count,
  );

  let index: { model: CityModel; find: (query: string) => SearchHit[] } | null = null;
  let hits: SearchHit[] = [];
  let active = 0;

  const go = (hit: SearchHit | undefined): void => {
    if (!hit) return;
    app.panel.value = null;
    app.select(hit.file, { focus: true });
  };
  const activate = (next: number): void => {
    results.children[active]?.removeAttribute('aria-selected');
    active = next;
    const row = results.children[active];
    row?.setAttribute('aria-selected', 'true');
    row?.scrollIntoView({ block: 'nearest' });
    setAttribute(input, 'aria-activedescendant', row?.id);
  };
  const update = (): void => {
    const model = app.model.peek();
    if (!model) return;
    if (index?.model !== model) index = { model, find: createIndex(model) };
    hits = index.find(input.value);
    replaceChildren(results, ...hits.slice(0, MAX_RESULTS).map((hit, i) => resultRow(model, hit, i, () => go(hit))));
    results.scrollTop = 0;
    active = 0;
    activate(0);
    setText(count, countText(input.value.trim(), hits.length));
  };
  input.addEventListener('input', update);
  input.addEventListener('keydown', (event) => {
    const shown = results.childElementCount;
    if (event.key === 'Enter' && !event.isComposing) go(hits[active]);
    else if (event.key === 'ArrowDown' && shown > 0) activate((active + 1) % shown);
    else if (event.key === 'ArrowUp' && shown > 0) activate((active + shown - 1) % shown);
    else return;
    event.preventDefault();
  });

  bindDialog(app, dialog, 'search');
  effect(() => {
    if (app.panel.value !== 'search') return;
    update();
    input.select();
  });
  return dialog;
}

function countText(query: string, found: number): string {
  if (query === '') return 'The largest files. Type to search all of them.';
  if (found === 0) return `No file has “${query}” in its path.`;
  if (found > MAX_RESULTS) return `${formatInt(found)} files match. The best ${MAX_RESULTS} are listed.`;
  return `${formatInt(found)} ${found === 1 ? 'file matches' : 'files match'}.`;
}

function resultRow(model: CityModel, hit: SearchHit, i: number, onclick: () => void): HTMLElement {
  const path = model.path(hit.file);
  const slash = path.lastIndexOf('/') + 1;
  const gone = (model.city.files.flags[hit.file] & 1) === 0;
  return h(
    'li',
    { class: 'search__row', id: `search-result-${i}`, role: 'option', onclick },
    h('span', { class: 'search__name' }, path.slice(slash)),
    h('span', { class: 'search__dir' }, path.slice(0, slash) || 'top level'),
    hit.former !== null && h('span', { class: 'search__was' }, `was ${hit.former}`),
    gone && h('span', { class: 'search__was' }, 'deleted since'),
  );
}
