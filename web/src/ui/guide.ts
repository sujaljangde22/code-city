import type { App } from '../app/app';
import { formatDate, formatInt, formatYear, plural } from '../app/format';
import type { CityModel } from '../app/model';
import { findSights, type Sight } from '../app/sights';
import { effect } from '../app/signal';
import { h, replaceChildren, uniqueId, type Child } from './dom';
import { icon } from './icons';
import { drawSample, type Sample } from './samples';

/**
 * What to do first: a few files that stand out, and the history to play. It has the place of the file details, so it
 * is there only while nothing is selected and the city stands at its last commit, which is the date it speaks of.
 */
export function createGuide(app: App): HTMLElement {
  const title = uniqueId('guide');
  const list = h('ul', { class: 'guide__list' });
  const root = h(
    'aside',
    { class: 'guide side glass scrolls', 'aria-labelledby': title, hidden: true },
    h(
      'header',
      { class: 'guide__header' },
      h('h2', { id: title }, 'Start here'),
      h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Close “Start here”', onclick: () => app.setGuide(false) }, icon('close')),
    ),
    h('p', { class: 'guide__lead' }, 'Every building is a file. More lines make it taller, and recent commits light its windows.'),
    list,
    h('button', { class: 'link guide__more', type: 'button', onclick: () => (app.panel.value = 'legend') }, 'Open the legend'),
  );

  /** The row that led away from here, to come back to. */
  let left: HTMLElement | null = null;
  const row = (sample: Child, what: string, which: string, note: string, act: () => void): HTMLElement => {
    const button = h(
      'button',
      {
        class: 'guide__row',
        type: 'button',
        onclick: () => {
          act();
          left = button;
        },
      },
      sample,
      h('span', { class: 'guide__what' }, what),
      h('span', { class: 'guide__which' }, which),
      h('span', { class: 'guide__note' }, note),
    );
    return h('li', {}, button);
  };
  const visit = (file: number) => () => {
    app.select(file, { focus: true });
    document.getElementById('inspector-title')?.focus();
  };

  effect(() => {
    const model = app.model.value;
    if (!model || model.city.partial) return;
    left = null;
    replaceChildren(
      list,
      model.lastSnapshot > 0 &&
        row(
          h('span', { class: 'guide__sample guide__sample--play' }, icon('play')),
          'Watch it grow',
          period(model.time(0), model.time(model.lastSnapshot)),
          `in ${plural(Math.round(app.clock.duration), 'second')}`,
          () => {
            app.clock.play();
            document.querySelector<HTMLElement>('.timeline__play')?.focus();
          },
        ),
      ...findSights(model).map((sight) => {
        const { sample, what, note } = describe(sight, model);
        return row(h('span', { class: 'guide__sample' }, drawSample(sample, '')), what, baseName(model.path(sight.file)), note, visit(sight.file));
      }),
    );
  });

  effect(() => {
    root.hidden = app.side.value !== 'guide';
    if (root.hidden || !left) return;
    if (document.activeElement === document.body) left.focus();
    left = null;
  });
  return root;
}

function describe(sight: Sight, model: CityModel): { sample: Sample; what: string; note: string } {
  switch (sight.kind) {
    case 'tallest':
      return { sample: 'height', what: 'Tallest building', note: plural(sight.lines, 'line') };
    case 'fixed':
      return {
        sample: 'fire',
        what: 'Most bug fixes',
        note: `${formatInt(sight.fixes)} so far${sight.alsoLikely ? ', and ranked most likely to get another' : ''}`,
      };
    case 'likely':
      return { sample: 'smoke', what: 'Most likely to need a fix', note: `ranked 1st of ${plural(sight.scored, 'source file')}` };
    case 'coupled':
      return {
        sample: 'tunnel',
        what: 'Hidden coupling',
        note: `changed together with ${withFolder(model.path(sight.partner))} ${plural(sight.together, 'time')}, with no direct import between them`,
      };
  }
}

function period(first: number, last: number): string {
  if (formatYear(first) !== formatYear(last)) return `${formatYear(first)} to ${formatYear(last)}`;
  return formatDate(first) === formatDate(last) ? formatDate(first) : `${formatDate(first)} to ${formatDate(last)}`;
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** Many files are called index or __init__, so the partner is named with its folder. */
const withFolder = (path: string): string => path.split('/').slice(-2).join('/');
