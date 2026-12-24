import type { App } from '../app/app';
import { describeFailure } from '../app/failures';
import { formatCount, formatDate, formatYearRange } from '../app/format';
import { STAGES, type Building, type Failure, type Stage } from '../app/machine';
import { encodeShare, plainLink } from '../app/share';
import type { CityModel } from '../app/model';
import { effect, signal } from '../app/signal';
import { listCities } from '../net/catalog';
import { repoUrl, type RepoRef } from '../net/repoUrl';
import type { CitySummary } from '../net/types';
import { h, replaceChildren, setAttribute, setText } from './dom';
import { icon } from './icons';

const SOURCE = 'https://github.com/sujaljangde22/code-city';
/** One row of cards. */
const MAX_LISTED = 6;

/** Pictures of the cities that ship with the site, by `owner__name`. */
const PICTURES = import.meta.glob<string>('../assets/cities/*.webp', { eager: true, query: '?url', import: 'default' });

/** A repo or path as a heading. A break is allowed after every slash, so long names wrap where a reader would. */
function heading(text: string, tag: 'h1' | 'h2' = 'h1', name = 'card__title'): HTMLElement {
  const parts = text.split('/').flatMap((part, i) => (i === 0 ? [part] : ['/', h('wbr'), part]));
  return h(tag, { class: name }, ...parts);
}

/** The name of the site, with its skyline. */
export function brand(): HTMLElement {
  return h('p', { class: 'brand' }, icon('skyline'), 'Code City');
}

/** Everything that happens before a city can be explored: the entry, opening, building and failures. */
export function createStart(app: App): HTMLElement {
  const landing = createLanding(app);
  const building = createBuilding(app);
  const other = h('div', { class: 'start__state' });
  const column = h('main', { class: 'start scrolls' }, createMasthead(app), landing, building, other);

  effect(() => {
    const screen = app.screen.value;
    column.hidden = screen.kind === 'exploring';
    landing.hidden = screen.kind !== 'landing';
    building.hidden = screen.kind !== 'building';
    other.hidden = screen.kind !== 'opening' && screen.kind !== 'failed';
    if (screen.kind === 'opening') {
      replaceChildren(
        other,
        h('div', { class: 'card card--middle glass' }, heading(name(screen.repo)), h('p', { class: 'card__text', role: 'status' }, 'Opening the city.')),
      );
    }
    if (screen.kind === 'failed') {
      const view = createFailure(app, screen.failure);
      replaceChildren(other, view);
      view.focus();
    }
  });
  return column;
}

const name = (repo: RepoRef): string => `${repo.owner}/${repo.name}`;

function createMasthead(app: App): HTMLElement {
  return h(
    'header',
    { class: 'masthead' },
    brand(),
    h('button', { class: 'masthead__link', type: 'button', 'aria-haspopup': 'dialog', onclick: () => app.togglePanel('how') }, 'How it works'),
    h('a', { class: 'masthead__link', href: SOURCE, target: '_blank', rel: 'noopener' }, 'GitHub'),
  );
}

function createLanding(app: App): HTMLElement {
  const input = h('input', {
    id: 'repo',
    class: 'entry__input',
    type: 'text',
    inputmode: 'url',
    autocomplete: 'off',
    autocapitalize: 'off',
    spellcheck: 'false',
    placeholder: 'github.com/owner/repo',
    'aria-describedby': 'repo-error',
    oninput: () => (app.inputError.value = null),
  });
  const submit = h('button', { class: 'button button--primary', type: 'submit' }, 'Build city');
  const error = h('p', { class: 'entry__error', id: 'repo-error', role: 'alert' });
  const form = h(
    'form',
    {
      class: 'entry',
      novalidate: true,
      onsubmit: (event: SubmitEvent) => {
        event.preventDefault();
        void app.submit(input.value);
      },
    },
    h('label', { class: 'visually-hidden', for: 'repo' }, 'Public GitHub repo'),
    h('div', { class: 'entry__row glass' }, input, submit),
    error,
  );
  const note = h('div', { class: 'start__note', role: 'status' });
  const list = h('ul', { class: 'shelf__cards' });
  const all = signal(false);
  const more = h('button', {
    class: 'link shelf__all',
    type: 'button',
    onclick: () => {
      all.value = true;
      list.children[MAX_LISTED]?.querySelector('a')?.focus();
    },
  });
  const directory = h('nav', { 'aria-label': 'Cities that are already built' }, list);
  const offline = h('p', { class: 'start__offline' });

  effect(() => {
    const message = app.inputError.value;
    setText(error, message ?? '');
    setAttribute(input, 'aria-invalid', message !== null && 'true');
    if (message !== null) input.focus();
  });
  effect(() => {
    submit.disabled = app.submitting.value;
    setText(submit, app.submitting.value ? 'Starting' : 'Build city');
  });
  effect(() => {
    const value = app.landingNote.value;
    if (value?.kind === 'offer') {
      input.value = name(value.repo);
      const online = app.catalog.value?.online ?? false;
      replaceChildren(
        note,
        h(
          'p',
          {},
          h('strong', {}, name(value.repo)),
          online
            ? ' has not been built here yet. Build it now and this link opens where it was made.'
            : app.live
              ? ' is not among the cities stored here, and the server that builds new ones is not answering. Try the link again later.'
              : ' is not one of the cities in this demo.',
        ),
      );
    } else replaceChildren(note, value && h('p', {}, value.text));
    note.hidden = value === null;
  });
  effect(() => {
    const catalog = app.catalog.value;
    const cities = catalog ? listCities(catalog) : [];
    const listed = all.value || cities.length <= MAX_LISTED ? cities : cities.slice(0, MAX_LISTED);
    replaceChildren(list, ...listed.map(cityCard));
    more.hidden = listed.length === cities.length;
    setText(more, `Show all ${cities.length} cities`);
    directory.hidden = cities.length === 0;
    offline.hidden = catalog === null || catalog.online;
    replaceChildren(offline, ...offlineText(app.live, cities.length > 0));
  });

  return h(
    'div',
    { class: 'landing' },
    h(
      'div',
      { class: 'hero' },
      h('h1', { class: 'hero__title' }, 'Every repo is a city'),
      h('p', { class: 'hero__lead' }, 'See any public GitHub project grow, commit by commit, as a skyline.'),
      form,
      note,
      offline,
    ),
    h('div', { class: 'shelf' }, h('div', { class: 'shelf__top' }, createCaption(app, 'landing'), more), directory),
  );
}

function offlineText(live: boolean, stored: boolean): (Node | string)[] {
  if (!live) {
    const own = h('a', { href: `${SOURCE}#run-it`, target: '_blank', rel: 'noopener' }, 'Run it yourself');
    return ['New repos cannot be analysed in this demo. ', own, ' to build one.'];
  }
  if (!stored) return ['The analysis server is not answering and no city is stored here. Try again later.'];
  return ['New repos cannot be analysed right now, because the analysis server is not answering. The cities below are complete.'];
}

function cityCard(city: CitySummary): HTMLElement {
  // The whole address: a bare fragment would pass for a link to a part of this page.
  const { href } = new URL(encodeShare(plainLink(city)), window.location.href);
  const picture = PICTURES[`../assets/cities/${city.owner}__${city.name}.webp`];
  const files = `${formatCount(city.files)} ${city.files === 1 ? 'file' : 'files'}`;
  const years = formatYearRange(city.firstCommit, city.lastCommit);
  return h(
    'li',
    {},
    h(
      'a',
      { class: 'city-card glass', href, title: name(city) },
      picture
        ? h('img', { class: 'city-card__picture', src: picture, alt: '', width: 600, height: 300, decoding: 'async' })
        : h('span', { class: 'city-card__picture city-card__picture--none' }, icon('skyline')),
      h('span', { class: 'city-card__line' }, h('span', { class: 'city-card__name' }, h('span', { class: 'visually-hidden' }, `${city.owner}/`), city.name), ' ', h('span', { class: 'city-card__years' }, years)),
      ' ',
      h('span', { class: 'city-card__facts' }, `${city.owner}, ${files}`),
    ),
  );
}

const STAGE_NAMES: Record<Stage, string> = {
  queued: 'Waiting for a free worker',
  clone: 'Fetching the repo',
  history: 'Reading every commit',
  sizes: 'Measuring files',
  parse: 'Parsing code',
  coupling: 'Finding files that change together',
  predict: 'Scoring files for likely fixes',
  encode: 'Packing the city',
};

function createBuilding(app: App): HTMLElement {
  const title = h('div');
  const percent = h('span', { class: 'build__percent' });
  const bar = h('progress', { class: 'build__bar', max: 1, 'aria-label': 'Analysis progress' });
  const stops = STAGES.map((stage) => {
    const detail = h('span', { class: 'line__detail' });
    return { stage, detail, element: h('li', { class: 'line__stop' }, h('span', { class: 'line__name' }, STAGE_NAMES[stage]), detail) };
  });
  const districts = h('p', { class: 'build__districts' });
  const connection = h('p', { class: 'build__connection' });
  const live = h('p', { class: 'visually-hidden', role: 'status' });
  const view = h(
    'section',
    { class: 'build card glass scrolls', 'aria-label': 'Building the city' },
    title,
    h('div', { class: 'build__progress' }, percent, bar),
    h('ol', { class: 'line' }, ...stops.map((stop) => stop.element)),
    districts,
    connection,
    h('button', { class: 'button', type: 'button', onclick: () => app.goHome() }, 'Back to start'),
    h('p', { class: 'build__aside' }, 'If you leave, the analysis keeps running and the city joins the list when it is done.'),
    live,
  );

  let shownRepo = '';
  effect(() => {
    const screen = app.screen.value;
    if (screen.kind !== 'building') return;
    if (shownRepo !== name(screen.repo)) {
      shownRepo = name(screen.repo);
      replaceChildren(title, heading(shownRepo));
    }
    setText(percent, `${Math.floor(screen.progress * 100)}%`);
    bar.value = screen.progress;
    const at = STAGES.indexOf(screen.stage);
    stops.forEach(({ detail, element }, i) => {
      element.dataset.state = i < at ? 'passed' : i === at ? 'current' : 'ahead';
      setAttribute(element, 'aria-current', i === at && 'step');
      // Without a number the message only says the name of the stage again.
      setText(detail, i === at && /\d/.test(screen.message) ? screen.message : '');
    });
    setText(districts, districtText(screen, app.model.value));
    setText(connection, connectionText(screen));
    setText(live, `${STAGE_NAMES[screen.stage]}. ${connectionText(screen)}`);
  });
  return view;
}

function districtText({ districts, raised }: Building, model: CityModel | null): string {
  if (districts === 0) return `Your city appears here once all files are measured.${model ? ` Until then you see ${model.repo}.` : ''}`;
  if (raised === 0) return `${districts} ${districts === 1 ? 'district is' : 'districts are'} laid out.`;
  return `${raised} of ${districts} ${districts === 1 ? 'district is' : 'districts are'} standing.`;
}

function connectionText({ attempt, connection }: Building): string {
  if (connection === 'reconnecting') return 'The connection dropped. Reconnecting.';
  if (connection === 'polling') return 'Live updates are blocked on this network, so districts appear all at once at the end.';
  return attempt > 1 ? `The first try failed. This is try ${attempt}.` : '';
}

function createFailure(app: App, failure: Failure): HTMLElement {
  const title = h('h1', { class: 'card__title' });
  const body = h('p', { class: 'card__text' });
  const again = (): void => {
    retry.disabled = true;
    app.retry();
  };
  const retry = h('button', { class: 'button button--primary', type: 'button', onclick: again }, 'Try again');
  const view = h(
    'section',
    { class: 'failure card card--middle glass', role: 'alert', tabindex: -1 },
    title,
    body,
    h(
      'div',
      { class: 'failure__actions' },
      retry,
      h('button', { class: 'button', type: 'button', onclick: () => app.goHome() }, 'Choose another repo'),
      h('a', { class: 'link', href: repoUrl(failure.repo), target: '_blank', rel: 'noopener' }, 'Look at it on GitHub', icon('external')),
    ),
  );
  const refresh = (): void => {
    const text = describeFailure(failure, Date.now());
    setText(title, text.title);
    setText(body, text.body);
    retry.hidden = !text.retry;
    const waiting = failure.retryAt !== null && failure.retryAt > Date.now();
    retry.disabled = waiting;
    if (waiting) setTimeout(() => view.isConnected && refresh(), 1000);
  };
  refresh();
  return view;
}

/** Names the city that stands behind the start page or the first part of an analysis, and the date it has reached. */
export function createCaption(app: App, on: 'landing' | 'building'): HTMLElement {
  const repo = h('span', { class: 'caption__name' });
  const date = h('span', { class: 'caption__date' });
  const view = h('p', { class: `caption caption--${on}`, 'aria-hidden': 'true' }, on === 'building' && h('span', {}, 'While you wait'), repo, date);
  effect(() => {
    const model = app.model.value;
    view.hidden = model === null || model.city.partial || app.screen.value.kind !== on;
    if (!model) return;
    setText(repo, model.repo);
    setText(date, formatDate(model.time(app.snapshot.value)));
  });
  return view;
}
