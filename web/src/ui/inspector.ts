import type { App } from '../app/app';
import { formatDate, formatInt, plural } from '../app/format';
import { isParsed, languageName } from '../app/languages';
import { CouplingKind, type CityModel } from '../app/model';
import { effect, signal } from '../app/signal';
import { repoUrl } from '../net/repoUrl';
import { h, replaceChildren, setAttribute, setText } from './dom';
import { createFileList, type Related } from './fileList';
import { forecast } from './forecast';
import { icon } from './icons';
import { createSparkline } from './sparkline';
import { createTabs } from './tabs';

const NOT_READ = 'Imports are read from Python, JavaScript and TypeScript files only.';

/** Facts about the selected file at the time on the clock. Built once; only changed parts are rewritten. */
export function createInspector(app: App): HTMLElement {
  const directory = h('p', { class: 'inspector__dir' });
  const fileName = h('h2', { class: 'inspector__name', id: 'inspector-title', tabindex: -1 });
  const former = h('p', { class: 'quiet' });
  const status = h('p', { class: 'inspector__status' });
  const githubLabel = h('span');
  const github = h('a', { class: 'link inspector__source', target: '_blank', rel: 'noopener' }, githubLabel, icon('external'));
  const facts = createFacts(former);
  const prediction = h('div', { class: 'inspector__forecast' });
  const ahead = h('p', { class: 'quiet' });
  const select = (file: number): void => {
    app.select(file, { focus: true });
    fileName.focus();
  };

  const imports = createFileList(select);
  const importers = createFileList(select);
  const hidden = createFileList(select);
  const unknown = createFileList(select);
  const hiddenPart = h(
    'section',
    {},
    h('h3', {}, 'Hidden coupling'),
    h('p', { class: 'quiet' }, 'These files often change in the same commits as this one, with no direct import between them.'),
    drawnAs('tunnel', 'Drawn as pink tunnels'),
    hidden.element,
  );
  const unknownPart = h(
    'section',
    {},
    h('h3', {}, 'Also change together'),
    h('p', { class: 'quiet' }, 'Imports are not read for this file or for the other one, so there may be a link between them that is not shown.'),
    unknown.element,
  );
  const uncoupled = h('p', { class: 'quiet' }, 'No file keeps changing together with this one, apart from those it imports or is imported by.');
  const importsKey = drawnAs('out', 'Drawn as amber roads');
  const importersKey = drawnAs('in', 'Drawn as blue roads');
  const people = h('div');
  const tabs = createTabs('What this file is linked to', [
    { name: 'Imports', panel: h('div', {}, importsKey, imports.element) },
    { name: 'Imported by', panel: h('div', {}, importersKey, importers.element) },
    { name: 'Coupled', panel: h('div', {}, hiddenPart, unknownPart, uncoupled) },
    { name: 'People', panel: people },
  ]);

  const full = signal(false);
  const resize = h('button', { class: 'icon-button inspector__resize', type: 'button', onclick: () => (full.value = !full.peek()) }, icon('expand'));
  const header = h(
    'header',
    { class: 'inspector__header' },
    h('div', { class: 'inspector__title' }, directory, fileName),
    resize,
    h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Close file details', onclick: () => app.select(null) }, icon('close')),
  );
  const body = h('div', { class: 'inspector__body scrolls' }, status, facts.main, createSparkline(app), prediction, facts.more, tabs.list, ...tabs.panels, github);
  const root = h('aside', { class: 'inspector side glass', 'aria-labelledby': 'inspector-title', hidden: true }, header, body);

  effect(() => {
    root.dataset.size = full.value ? 'full' : 'peek';
    setAttribute(resize, 'aria-label', full.value ? 'Show less' : 'Show all details');
    setAttribute(resize, 'aria-expanded', full.value ? 'true' : 'false');
  });
  swipe(header, (direction) => {
    if (direction === 'up') full.value = true;
    else if (full.peek()) full.value = false;
    else app.select(null);
  });

  // What never changes with time.
  effect(() => {
    const model = app.model.value;
    const file = app.selected.value;
    root.hidden = app.side.value !== 'file';
    if (!model || file === null) return;
    body.scrollTop = 0;
    replaceChildren(prediction, forecast(model, file, ahead));

    const couplings = model.couplings(file);
    const ofKind = (kind: number): Related[] => couplings.filter((c) => c.kind === kind).map((c) => ({ file: c.file, note: togetherNote(c.together) }));
    const [secret, open] = [ofKind(CouplingKind.Hidden), ofKind(CouplingKind.Unknown)];
    hidden.show(model, secret, model.lastSnapshot, '');
    unknown.show(model, open, model.lastSnapshot, '');
    hiddenPart.hidden = secret.length === 0;
    unknownPart.hidden = open.length === 0;
    uncoupled.hidden = secret.length + open.length > 0;
    replaceChildren(people, ...peopleContent(model, file));
  });

  // What does.
  let settled: number | null = null;
  effect(() => {
    const model = app.model.value;
    const file = app.selected.value;
    if (!model || file === null) {
      settled = null;
      return;
    }
    const snapshot = app.snapshot.value;
    const path = model.pathAt(file, snapshot);
    const slash = path.lastIndexOf('/') + 1;
    setText(directory, path.slice(0, Math.max(0, slash - 1)) || 'Top level');
    setText(fileName, path.slice(slash));
    fileName.title = path;

    ahead.hidden = snapshot === model.lastSnapshot;

    const others = model.otherPaths(file, snapshot);
    former.hidden = others.length === 0;
    setText(former, others.length > 0 ? `Has also been at ${others.join(', ')}` : '');

    const size = model.sizeAt(file, snapshot);
    const life = model.lifespan(file);
    status.hidden = size !== null;
    if (!size) setText(status, absence(model, life, snapshot));
    const lang = model.city.files.lang[file];
    facts.show(lang, size, model.activityUpTo(file, snapshot));

    const { repo } = model.city.meta;
    const shown = size ? snapshot : life && (snapshot < life.from ? life.from : life.to);
    github.hidden = shown === null;
    if (shown !== null) {
      const encoded = model.pathAt(file, shown).split('/').map(encodeURIComponent).join('/');
      github.href = `${repoUrl(repo)}/blob/${model.sha(shown)}/${encoded}`;
      setText(githubLabel, size ? 'View this version on GitHub' : `View it on GitHub as of ${formatDate(model.time(shown))}`);
    }

    const couplings = model.couplings(file);
    const together = new Map(couplings.map((c) => [c.file, c.together]));
    const related = (other: number): Related => {
      const times = together.get(other);
      return { file: other, note: times === undefined ? '' : togetherNote(times) };
    };
    const out = model.importsOf(file, snapshot).map(related);
    const back = model.importersOf(file, snapshot).map(related);
    imports.show(model, out, snapshot, isParsed(lang) ? 'It imports no other file of this repo at this date.' : NOT_READ);
    importers.show(model, back, snapshot, `No file imports it at this date.${isParsed(lang) ? '' : ` ${NOT_READ}`}`);
    importsKey.hidden = out.length === 0;
    importersKey.hidden = back.length === 0;
    tabs.count(0, out.length);
    tabs.count(1, back.length);
    tabs.count(2, couplings.filter(({ kind }) => kind === CouplingKind.Hidden || kind === CouplingKind.Unknown).length);
    tabs.count(3, model.authors(file).distinct);
    // Each file opens on something to read. Not in an effect of its own, which could run before the counts are known.
    if (file !== settled) tabs.settle();
    settled = file;
  });

  return root;
}

function absence(model: CityModel, life: { from: number; to: number } | null, snapshot: number): string {
  if (!life) return 'This file is in none of the snapshots.';
  if (snapshot < life.from) return `Not built yet. It first appears on ${formatDate(model.time(life.from))}.`;
  if (snapshot > life.to) return `Deleted. It was last here on ${formatDate(model.time(life.to))}.`;
  return 'Deleted at this date, and brought back later.';
}

const togetherNote = (times: number): string => `changed together ${plural(times, 'time')}`;

/** How the renderer draws these links between buildings. */
const drawnAs = (link: 'out' | 'in' | 'tunnel', text: string): HTMLElement => h('p', { class: 'drawn-as', 'data-link': link }, text);

type FactKey = 'lines' | 'commits' | 'fixes' | 'language' | 'functions' | 'complexity' | 'churn';

/** Three numbers at first sight, the others behind one press. */
function createFacts(former: HTMLElement) {
  const values = {} as Record<FactKey, HTMLElement>;
  const fact = (key: FactKey, label: string): HTMLElement => {
    values[key] = h('dd');
    return h('div', { class: `fact fact--${key}` }, h('dt', {}, label), values[key]);
  };
  const main = h('dl', { class: 'facts' }, fact('lines', 'lines'), fact('commits', 'commits'), fact('fixes', 'bug fixes'));
  const more = h(
    'details',
    { class: 'more more--facts' },
    h('summary', {}, 'More numbers'),
    h('dl', { class: 'ledger' }, fact('functions', 'Functions'), fact('complexity', 'Complexity'), fact('churn', 'Lines changed'), fact('language', 'Language')),
    former,
  );
  return {
    main,
    more,
    show(lang: number, size: ReturnType<CityModel['sizeAt']>, activity: ReturnType<CityModel['activityUpTo']>): void {
      const parsed = isParsed(lang);
      setText(values.language, languageName(lang));
      setText(values.lines, size ? formatInt(size.loc) : '–');
      setText(values.functions, size && parsed ? formatInt(size.functions) : '–');
      setText(values.complexity, size && parsed ? formatInt(size.complexity) : '–');
      setText(values.commits, formatInt(activity.commits));
      setText(values.churn, formatInt(activity.churn));
      setText(values.fixes, formatInt(activity.fixes));
      setText(values.lines.previousElementSibling!, size?.loc === 1 ? 'line' : 'lines');
      setText(values.commits.previousElementSibling!, activity.commits === 1 ? 'commit' : 'commits');
      setText(values.fixes.previousElementSibling!, activity.fixes === 1 ? 'bug fix' : 'bug fixes');
    },
  };
}

function peopleContent(model: CityModel, file: number): HTMLElement[] {
  const { distinct, top } = model.authors(file);
  if (top.length === 0) return [h('p', { class: 'quiet' }, 'No authors are recorded for this file.')];
  const rest = distinct - top.length;
  return [
    h('p', { class: 'quiet' }, 'Commits to this file, over its whole history'),
    h(
      'ol',
      { class: 'authors' },
      ...top.map(({ name, commits }) =>
        h('li', {}, h('span', { class: 'authors__name', title: name }, name), h('span', { class: 'authors__commits' }, plural(commits, 'commit'))),
      ),
    ),
    ...(rest > 0 ? [h('p', { class: 'quiet' }, `and ${plural(rest, 'more author', 'more authors')}`)] : []),
  ];
}

/** Vertical flicks on a touch screen. */
function swipe(target: HTMLElement, react: (direction: 'up' | 'down') => void): void {
  let from: number | null = null;
  target.addEventListener('pointerdown', (event) => (from = event.pointerType === 'mouse' ? null : event.clientY));
  target.addEventListener('pointerup', (event) => {
    if (from === null) return;
    const distance = event.clientY - from;
    from = null;
    if (Math.abs(distance) > 30) react(distance < 0 ? 'up' : 'down');
  });
  target.addEventListener('pointercancel', () => (from = null));
}
