import type { App } from '../app/app';
import { formatDate, formatDuration, formatInt, plural, shortSha } from '../app/format';
import type { CityModel } from '../app/model';
import { effect } from '../app/signal';
import { repoUrl } from '../net/repoUrl';
import { createBoard } from './dialog';
import { h, replaceChildren } from './dom';
import { icon } from './icons';

/** What was counted, what was left out and how it was done. */
export function createFacts(app: App): HTMLElement {
  const body = h('div', { class: 'board__body' });
  effect(() => {
    const model = app.model.value;
    if (model && app.panel.value === 'facts') replaceChildren(body, ...factsContent(model));
  });
  return createBoard(app, 'facts', 'City facts', body);
}

function factsContent(model: CityModel): HTMLElement[] {
  const { meta, snapshotCount } = model.city;
  const { counts, params, prediction, timingsMs, repo } = meta;
  const left = [
    [counts.excludedBinary, 'binary'],
    [counts.excludedGenerated, 'generated, minified or vendored'],
    [counts.excludedByLimit, 'over the size or file limit'],
  ] as const;
  const excluded = left.filter(([n]) => n > 0).map(([n, what]) => `${formatInt(n)} ${what}`);
  const total = Object.values(timingsMs).reduce((sum, ms) => sum + ms, 0);
  return [
    table([
      ['Commits', formatInt(counts.commits)],
      ['On the main line', `${formatInt(counts.mainline)}, shown as ${plural(snapshotCount, 'snapshot')}`],
      ['Files, deleted ones included', formatInt(counts.files)],
      ['Authors', formatInt(counts.authors)],
      ['First commit shown', formatDate(model.time(0))],
      ['Last commit', `${formatDate(model.time(model.lastSnapshot))}, ${shortSha(repo.head)} on ${repo.branch}`],
      ['Left out', excluded.length > 0 ? `${excluded.join(', ')} files` : 'Nothing'],
      ['Analysed', `${formatDate(meta.generatedAt)}, in ${formatDuration(total)}`],
    ]),
    ...(meta.warnings.length > 0
      ? [h('h3', {}, 'Warnings from the analysis'), h('ul', { class: 'warnings' }, ...meta.warnings.map((text) => h('li', {}, icon('warning'), text)))]
      : []),
    h('h3', {}, 'How to read the numbers'),
    h(
      'p',
      {},
      'Commits, changed lines and authors are counted from every commit except merges. A commit counts as a bug fix when its message says so and it changes more than docs or tests. That misses fixes that are not named, and includes some that fixed no real bug.',
    ),
    h(
      'p',
      {},
      `Two files are called coupled when they changed together in at least ${params['couplingMinTogether']} commits, and in at least ${Math.round(params['couplingMinStrength'] * 100)}% of the commits that touched either. Commits that touch more than ${params['couplingMaxFiles']} files are ignored. The coupling is called hidden when there never was a direct import between the two. They can still be linked through a third file.`,
    ),
    h(
      'p',
      {},
      prediction
        ? `Fix predictions come from the model “${prediction.model}” and use history up to ${formatDate(prediction.cutoff)}.${prediction.withinTestedRange ? '' : ' It was tested on repos with at least 60 source files and 100 bug fixes in two years. This one is smaller or quieter, so its predictions are a guess.'}${prediction.inTrainingSet ? ' This repo was part of its training data, so the ranking looks better here than on a new repo.' : ''}`
        : 'There are no fix predictions for this city, so nothing smokes.',
    ),
    h('p', {}, h('a', { class: 'link', href: repoUrl(repo), target: '_blank', rel: 'noopener' }, 'Open the repo on GitHub', icon('external'))),
  ];
}

const table = (rows: [string, string][]): HTMLElement =>
  h('dl', { class: 'ledger' }, ...rows.map(([term, value]) => h('div', {}, h('dt', {}, term), h('dd', {}, value))));

const SHORTCUTS: [string[], string][] = [
  [['/'], 'Find a file'],
  [['Space'], 'Play or pause history'],
  [[',', '.'], 'One snapshot back or ahead'],
  [['[', ']'], 'Slower or faster playback'],
  [['←', '→', '↑', '↓'], 'Turn and tilt, with Shift to slide'],
  [['+', '−'], 'Closer or further'],
  [['O'], 'Overview from above'],
  [['V'], 'Switch between orbit and walk'],
  [['F'], 'Start or stop the flyover'],
  [['C'], 'Copy a link to this view'],
  [['L'], 'Show or hide the legend'],
  [['I'], 'City facts'],
  [['?'], 'This help'],
  [['Esc'], 'Close, stop or deselect'],
];

export function createHelp(app: App, canWalk: () => boolean): HTMLElement {
  const toggle = h('input', {
    type: 'checkbox',
    id: 'shortcuts-toggle',
    onchange: () => app.setShortcuts(toggle.checked),
  });
  effect(() => (toggle.checked = app.shortcutsEnabled.value));
  const keys = (names: string[]): HTMLElement[] => names.map((key) => h('kbd', {}, key));
  const row = (names: string[], what: string): HTMLElement => h('div', {}, h('dt', {}, ...keys(names)), h('dd', {}, what));
  const mouse = (gesture: string, what: string): HTMLElement => h('div', {}, h('dt', {}, gesture), h('dd', {}, what));
  const body = h('div', { class: 'board__body help' });
  effect(() => {
    if (app.panel.value !== 'help') return;
    const walking = canWalk();
    replaceChildren(
      body,
      h(
        'div',
        { class: 'help__columns' },
        h(
          'section',
          {},
          h('h3', {}, 'Looking around'),
          h(
            'dl',
            { class: 'keys' },
            mouse('Drag', 'Turn the city'),
            mouse(walking ? 'Right-drag' : 'Two-finger drag', 'Slide over it'),
            mouse(walking ? 'Scroll' : 'Pinch', 'Closer or further'),
            mouse(walking ? 'Click' : 'Tap', 'Select a building, or the ground to deselect'),
            ...(walking ? [row(['W', 'A', 'S', 'D'], 'Walk, in walk mode'), row(['Shift'], 'Hold to run')] : []),
          ),
        ),
        walking &&
          h(
            'section',
            {},
            h('h3', {}, 'Keyboard'),
            h('dl', { class: 'keys' }, ...SHORTCUTS.map(([names, what]) => row(names, what))),
            h('p', { class: 'help__toggle' }, toggle, h('label', { for: 'shortcuts-toggle' }, 'Single-key shortcuts')),
          ),
      ),
      h('h3', {}, 'What you are looking at'),
      h(
        'p',
        {},
        'Every file the repo has ever had owns one plot, and the plot never moves. The timeline sets the date: buildings rise when files are added, grow and shrink with them, and leave an empty plot when they are deleted.',
      ),
      h(
        'p',
        { class: 'help__links' },
        h('button', { class: 'link', type: 'button', onclick: () => (app.panel.value = 'legend') }, 'Open the legend'),
        h(
          'button',
          {
            class: 'link',
            type: 'button',
            onclick: () => {
              app.setGuide(true);
              app.panel.value = null;
            },
          },
          'Show “Start here” again',
        ),
      ),
    );
  });
  return createBoard(app, 'help', 'Help', body);
}
