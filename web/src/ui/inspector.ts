import type { App } from '../app/app';
import { formatDate, formatInt, plural } from '../app/format';
import { isParsed, languageName } from '../app/languages';
import { CouplingKind, type CityModel, type CouplingRow } from '../app/model';
import { effect, signal } from '../app/signal';
import { repoUrl } from '../net/repoUrl';
import { h, replaceChildren, setAttribute, setText, svg, uniqueId } from './dom';
import { icon } from './icons';

const SHORT_LIST = 6;

/** Facts about the selected file at the time on the clock. Built once; only changed parts are rewritten. */
export function createInspector(app: App): HTMLElement {
  const directory = h('p', { class: 'inspector__dir' });
  const fileName = h('h2', { class: 'plate plate--file', id: 'inspector-title', tabindex: -1 });
  const former = h('p', { class: 'inspector__former' });
  const status = h('p', { class: 'inspector__status' });
  const githubLabel = h('span');
  const github = h('a', { class: 'link', target: '_blank', rel: 'noopener' }, githubLabel, icon('external'));
  const facts = createFacts();
  const history = createSparkline(app);
  const prediction = h('div', { class: 'inspector__section', hidden: true });
  const authors = h('div', { class: 'inspector__section' });
  const select = (file: number): void => {
    app.select(file, { focus: true });
    fileName.focus();
  };
  const hidden = createFileList('Hidden coupling', select, 'hidden');
  const unknown = createFileList('Change together, reason unknown', select);
  const imports = createFileList('Imports', select, 'out');
  const importers = createFileList('Imported by', select, 'in');
  const parsedNote = h('p', { class: 'inspector__note' });

  const full = signal(false);
  const resize = h('button', { class: 'icon-button inspector__resize', type: 'button', onclick: () => (full.value = !full.peek()) }, icon('expand'));
  const header = h(
    'header',
    { class: 'inspector__header' },
    h('div', { class: 'inspector__title' }, directory, fileName),
    resize,
    h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Close file details', onclick: () => app.select(null) }, icon('close')),
  );
  const body = h(
    'div',
    { class: 'inspector__body' },
    status,
    facts.element,
    history,
    former,
    prediction,
    hidden.element,
    unknown.element,
    imports.element,
    importers.element,
    parsedNote,
    authors,
    github,
  );
  const root = h('aside', { class: 'inspector', 'aria-labelledby': 'inspector-title', hidden: true }, header, body);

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
    root.hidden = model === null || file === null || app.screen.value.kind !== 'exploring';
    if (!model || file === null) return;
    body.scrollTop = 0;
    replaceChildren(prediction, ...predictionContent(model, file));
    prediction.hidden = prediction.childElementCount === 0;
    replaceChildren(authors, ...authorsContent(model, file));

    const couplings = model.couplings(file);
    hidden.show(model, couplings.filter((c) => c.kind === CouplingKind.Hidden).map((c) => ({ file: c.file, note: couplingNote(c) })));
    unknown.show(
      model,
      couplings.filter((c) => c.kind === CouplingKind.Unknown).map((c) => ({ file: c.file, note: couplingNote(c, model, file) })),
    );
    const lang = model.city.files.lang[file];
    setText(
      parsedNote,
      isParsed(lang) ? '' : 'Imports, functions and complexity are read from Python, JavaScript and TypeScript files only, so none are shown here.',
    );
    parsedNote.hidden = isParsed(lang);
  });

  // What does.
  effect(() => {
    const model = app.model.value;
    const file = app.selected.value;
    if (!model || file === null) return;
    const snapshot = app.snapshot.value;
    const path = model.pathAt(file, snapshot);
    const slash = path.lastIndexOf('/') + 1;
    setText(directory, path.slice(0, slash) || 'Top level');
    setText(fileName, path.slice(slash));
    fileName.title = path;

    const others = model.otherPaths(file, snapshot);
    former.hidden = others.length === 0;
    setText(former, others.length > 0 ? `Has also been at ${others.join(', ')}` : '');

    const size = model.sizeAt(file, snapshot);
    const life = model.lifespan(file);
    status.hidden = size !== null;
    if (!size) setText(status, absence(model, life, snapshot));
    facts.show(model.city.files.lang[file], size, model.activityUpTo(file, snapshot));

    const { repo } = model.city.meta;
    const shown = size ? snapshot : life && (snapshot < life.from ? life.from : life.to);
    github.hidden = shown === null;
    if (shown !== null) {
      const encoded = model.pathAt(file, shown).split('/').map(encodeURIComponent).join('/');
      github.href = `${repoUrl(repo)}/blob/${model.sha(shown)}/${encoded}`;
      setText(githubLabel, size ? 'View this version on GitHub' : `View it on GitHub as of ${formatDate(model.time(shown))}`);
    }

    const together = new Map(model.couplings(file).map((c) => [c.file, c.together]));
    const related = (other: number): Related => {
      const times = together.get(other);
      return { file: other, note: times === undefined ? '' : `changed together ${plural(times, 'time')}` };
    };
    imports.show(model, model.importsOf(file, snapshot).map(related), snapshot);
    importers.show(model, model.importersOf(file, snapshot).map(related), snapshot);
  });

  return root;
}

function absence(model: CityModel, life: { from: number; to: number } | null, snapshot: number): string {
  if (!life) return 'This file is in none of the snapshots.';
  if (snapshot < life.from) return `Not built yet. It first appears on ${formatDate(model.time(life.from))}.`;
  if (snapshot > life.to) return `Deleted. It was last here on ${formatDate(model.time(life.to))}.`;
  return 'Deleted at this date, and brought back later.';
}

function couplingNote({ together }: CouplingRow, model?: CityModel, file?: number): string {
  const times = `changed together ${plural(together, 'time')}`;
  if (!model || file === undefined) return `${times}, no import between them`;
  return `${times}. Imports are not read for at least one of the two, so there may be one`;
}

function createFacts() {
  const rows = {
    language: 'Language',
    lines: 'Lines',
    functions: 'Functions',
    complexity: 'Complexity',
    commits: 'Commits',
    churn: 'Lines changed',
    fixes: 'Bug fixes',
  } as const;
  type Key = keyof typeof rows;
  const values = {} as Record<Key, HTMLElement>;
  const items = (Object.keys(rows) as Key[]).map((key) => {
    values[key] = h('dd');
    return h('div', { class: `fact fact--${key}` }, h('dt', {}, rows[key]), values[key]);
  });
  return {
    element: h('dl', { class: 'facts' }, ...items),
    show(lang: number, size: ReturnType<CityModel['sizeAt']>, activity: ReturnType<CityModel['activityUpTo']>): void {
      const parsed = isParsed(lang);
      setText(values.language, languageName(lang));
      setText(values.lines, size ? formatInt(size.loc) : '–');
      setText(values.functions, size && parsed ? formatInt(size.functions) : '–');
      setText(values.complexity, size && parsed ? formatInt(size.complexity) : '–');
      setText(values.commits, formatInt(activity.commits));
      setText(values.churn, formatInt(activity.churn));
      setText(values.fixes, formatInt(activity.fixes));
      values.fixes.parentElement!.classList.toggle('is-burning', activity.fixes > 0);
    },
  };
}

function predictionContent(model: CityModel, file: number): HTMLElement[] {
  const result = model.prediction(file);
  const meta = model.city.meta.prediction;
  if (!result || !meta) return [];
  const months = Math.round(meta.horizonDays / 30);
  return [
    h('h3', {}, 'Fix prediction'),
    h(
      'p',
      { class: 'inspector__rank' },
      h('strong', {}, `${formatInt(result.rank)}${ordinal(result.rank)}`),
      ` most likely of ${formatInt(result.scored)} files`,
    ),
    h('p', { class: 'inspector__note' }, `by “${meta.model}”, as of ${formatDate(meta.cutoff)}`),
    h(
      'details',
      { class: 'inspector__more' },
      h('summary', {}, 'What this means'),
      h(
        'p',
        {},
        `Files are ranked by how likely they are to get a bug-fix commit within ${months} months of that date. This one scores ${formatScore(result.score)}.${SIMPLE_RULES[meta.model] ?? ''}`,
      ),
      h('p', {}, 'It has only seen past commits. It does not know of any actual bug, and it says nothing about the people who wrote the file.'),
      meta.inTrainingSet && h('p', {}, 'This repo was part of the training data, so its ranking looks better than it would on a new repo.'),
    ),
  ];
}

/** Baselines ship when they are as good as a trained model; the reader should know that nothing was learned. */
const SIMPLE_RULES: Record<string, string> = {
  'most-changed-files': ' It is a simple rule, not a trained model: the more commits a file has had, the higher it ranks.',
  'largest-files': ' It is a simple rule, not a trained model: the more lines a file has, the higher it ranks.',
};

/** Trained models score from 0 to 1; rules score by a count. */
const formatScore = (score: number): string => (score <= 1 ? score.toFixed(2) : formatInt(Math.round(score)));

function ordinal(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return 'th';
  return ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
}

function authorsContent(model: CityModel, file: number): HTMLElement[] {
  const { distinct, top } = model.authors(file);
  if (top.length === 0) return [];
  const rest = distinct - top.length;
  return [
    h('h3', {}, 'Authors, whole history'),
    h(
      'ol',
      { class: 'authors' },
      ...top.map(({ name, commits }) =>
        h('li', {}, h('span', { class: 'authors__name', title: name }, name), h('span', { class: 'authors__commits' }, plural(commits, 'commit'))),
      ),
    ),
    ...(rest > 0 ? [h('p', { class: 'inspector__note' }, `and ${plural(rest, 'more author', 'more authors')}`)] : []),
  ];
}

interface Related { file: number; note: string }

/** A titled list of files that can be walked to. Long lists open on request; an empty one is not shown. */
function createFileList(title: string, select: (file: number) => void, link: 'out' | 'in' | 'hidden' | null = null) {
  const heading = h('h3', { id: uniqueId('files') });
  const list = h('ul', { class: 'files', 'aria-labelledby': heading.id });
  const more = h('button', { class: 'link', type: 'button' });
  const element = h('section', { class: 'inspector__section', 'data-link': link, hidden: true }, heading, list, more);
  let shown = '';
  return {
    element,
    show(model: CityModel, files: Related[], snapshot = model.lastSnapshot): void {
      const rows = files.map((row) => ({ ...row, path: model.pathAt(row.file, snapshot) }));
      const key = rows.map(({ path, note }) => `${path}\n${note}`).join('\n');
      if (key === shown) return;
      shown = key;
      element.hidden = rows.length === 0;
      replaceChildren(heading, title, ' ', h('span', { class: 'count' }, formatInt(rows.length)));
      const render = (limit: number): void => {
        replaceChildren(list, ...rows.slice(0, limit).map(({ file, note, path }) => {
          const slash = path.lastIndexOf('/') + 1;
          return h(
            'li',
            {},
            h(
              'button',
              { class: 'files__row', type: 'button', title: path, onclick: () => select(file) },
              h('span', { class: 'files__path' }, h('span', { class: 'files__dir' }, path.slice(0, slash)), h('span', { class: 'files__name' }, path.slice(slash))),
              note !== '' && h('span', { class: 'files__note' }, note),
            ),
          );
        }));
        more.hidden = rows.length <= limit;
      };
      setText(more, `Show all ${formatInt(rows.length)}`);
      more.onclick = () => {
        const next = list.childElementCount;
        render(rows.length);
        list.children[next].querySelector('button')?.focus();
      };
      render(rows.length <= SHORT_LIST + 1 ? rows.length : SHORT_LIST);
    },
  };
}

/** Lines over the whole history, on the same axis as the timeline. */
function createSparkline(app: App): HTMLElement {
  const peak = h('span', { class: 'spark__peak' });
  const chart = h('div', { class: 'spark__chart' });
  const marker = h('div', { class: 'spark__marker' });
  const root = h('figure', { class: 'spark' }, h('figcaption', {}, 'Lines over time', peak), h('div', { class: 'spark__plot' }, chart, marker));

  effect(() => {
    const model = app.model.value;
    const file = app.selected.value;
    if (!model || file === null) return;
    const series = model.sizeSeries(file);
    const count = series.length;
    let top = 0;
    for (const value of series) if (value > top) top = value;
    root.hidden = count < 2 || Number.isNaN(series.reduce((a, b) => (Number.isNaN(a) ? b : a), NaN));
    setText(peak, `largest ${plural(top, 'line')}`);
    let area = '';
    let line = '';
    for (let s = 0; s < count; s++) {
      if (Number.isNaN(series[s])) continue;
      const y = (1 - series[s] / (top || 1)).toFixed(4);
      const starts = s === 0 || Number.isNaN(series[s - 1]);
      const ends = s === count - 1 || Number.isNaN(series[s + 1]);
      area += starts ? `M${s} 1V${y}H${s + 1}` : `V${y}H${s + 1}`;
      line += starts ? `M${s} ${y}H${s + 1}` : `V${y}H${s + 1}`;
      if (ends) area += 'V1Z';
    }
    replaceChildren(
      chart,
      svg(
        'svg',
        { viewBox: `0 0 ${count} 1`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `Size over time, at most ${plural(top, 'line')}` },
        svg('path', { class: 'spark__area', d: area }),
        svg('path', { class: 'spark__line', d: line }),
      ),
    );
  });
  effect(() => {
    const model = app.model.value;
    if (model) marker.style.left = `${((app.clock.time.value + 0.5) / model.city.snapshotCount) * 100}%`;
  });
  return root;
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
