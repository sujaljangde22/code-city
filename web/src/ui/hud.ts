import type { App } from '../app/app';
import { formatCount, formatYearRange } from '../app/format';
import { effect, type ReadonlySignal } from '../app/signal';
import type { CameraMode } from '../types';
import { h, setAttribute, setText } from './dom';
import { icon, type IconName } from './icons';

/** The repo's street sign, top left: the way home, and the door to the city's facts. */
export function createSign(app: App): HTMLElement {
  const owner = h('span', { class: 'sign__owner' });
  const name = h('span', { class: 'sign__name' });
  const summary = h('span');
  return h(
    'header',
    { class: 'sign' },
    h('button', { class: 'icon-button sign__home', type: 'button', 'aria-label': 'Back to start', onclick: () => app.goHome() }, icon('back')),
    h('h1', { class: 'plate plate--sign' }, owner, h('wbr'), name),
    h('button', { class: 'sign__facts', type: 'button', 'aria-haspopup': 'dialog', onclick: () => app.togglePanel('facts') }, summary),
    watch(() => {
      const model = app.model.value;
      if (!model) return;
      const { repo, counts } = model.city.meta;
      setText(owner, `${repo.owner}/`);
      setText(name, repo.name);
      setText(
        summary,
        `${formatCount(counts.commits)} commits, ${formatCount(counts.files)} files, ${formatYearRange(model.time(0), model.time(model.lastSnapshot))}`,
      );
    }),
  );
}

export function createToolbar(app: App, canWalk: ReadonlySignal<boolean>): HTMLElement {
  const walk = modeButton(app, 'walk', 'Walk');
  const modes = h('div', { class: 'toolbar__modes', role: 'group', 'aria-label': 'Camera' }, modeButton(app, 'orbit', 'Orbit'), walk);
  const flyover = tool('flyover', 'Flyover', () => app.toggleFlyover());
  const legend = tool('legend', 'Legend', () => app.togglePanel('legend'));
  const help = tool('help', 'Help', () => app.togglePanel('help'), { 'aria-haspopup': 'dialog' });
  const more = h(
    'button',
    { class: 'icon-button toolbar__more', type: 'button', 'aria-label': 'More tools', onclick: () => app.togglePanel('menu') },
    icon('more'),
  );
  const root = h(
    'nav',
    { class: 'toolbar', 'aria-label': 'City tools' },
    h(
      'button',
      { class: 'tool toolbar__search', type: 'button', 'aria-label': 'Find a file', 'aria-haspopup': 'dialog', onclick: () => app.togglePanel('search') },
      icon('search'),
      h('span', {}, 'Find a file'),
      h('kbd', { 'aria-hidden': 'true' }, '/'),
    ),
    more,
    h(
      'div',
      { class: 'toolbar__rest' },
      modes,
      tool('overview', 'Overview', () => app.resetView()),
      flyover,
      tool('link', 'Copy link', () => void copyLink(app)),
      legend,
      help,
    ),
  );
  effect(() => (modes.hidden = !canWalk.value));
  effect(() => setAttribute(flyover, 'aria-pressed', app.flyover.value ? 'true' : 'false'));
  effect(() => {
    setAttribute(legend, 'aria-expanded', app.panel.value === 'legend' ? 'true' : 'false');
    setAttribute(more, 'aria-expanded', app.panel.value === 'menu' ? 'true' : 'false');
    root.dataset.open = String(app.panel.value === 'menu');
  });
  return root;
}

function tool(name: IconName, label: string, act: () => void, props: Record<string, string> = {}): HTMLButtonElement {
  return h('button', { class: 'tool', type: 'button', onclick: act, ...props }, icon(name), h('span', {}, label));
}

function modeButton(app: App, mode: CameraMode, label: string): HTMLButtonElement {
  const button = tool(mode, label, () => app.setMode(mode));
  effect(() => setAttribute(button, 'aria-pressed', app.mode.value === mode ? 'true' : 'false'));
  return button;
}

/** Runs an effect for as long as the page lives; for places that want a child, not a statement. */
function watch(fn: () => void): null {
  effect(fn);
  return null;
}

export async function copyLink(app: App): Promise<void> {
  const link = app.link();
  try {
    await navigator.clipboard.writeText(link);
    app.say('Link copied. It opens this city at this date, from this spot.');
  } catch {
    // Clipboard access can be denied; the address bar always works.
    window.history.replaceState(null, '', link);
    app.say('Copying is blocked here. The address bar already holds the link.');
  }
}
