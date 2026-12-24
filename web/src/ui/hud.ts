import type { App } from '../app/app';
import { formatCount, formatYearRange } from '../app/format';
import { effect, type ReadonlySignal } from '../app/signal';
import type { CameraMode } from '../types';
import { h, setAttribute, setText } from './dom';
import { icon, type IconName } from './icons';

/** Top left: the way home, the repo, and the door to the city's facts. */
export function createSign(app: App): HTMLElement {
  const owner = h('span', { class: 'sign__owner' });
  const name = h('span', { class: 'sign__name' });
  const title = h('h1', { class: 'sign__repo' }, owner, h('wbr'), name);
  const files = h('button', { class: 'sign__facts', type: 'button', 'aria-haspopup': 'dialog', onclick: () => app.togglePanel('facts') });
  effect(() => {
    const model = app.model.value;
    if (!model) return;
    const { repo, counts } = model.city.meta;
    setText(owner, `${repo.owner}/`);
    setText(name, repo.name);
    title.title = model.repo;
    setText(files, counts.files === 1 ? '1 file' : `${formatCount(counts.files)} files`);
    files.title = `${formatCount(counts.commits)} commits, ${formatYearRange(model.time(0), model.time(model.lastSnapshot))}. Press for all facts`;
  });
  return h(
    'header',
    { class: 'sign glass' },
    h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Back to start', onclick: () => app.goHome() }, icon('back')),
    title,
    files,
  );
}

export function createToolbar(app: App, canWalk: ReadonlySignal<boolean>): HTMLElement {
  const orbit = modeButton(app, 'orbit', 'Orbit');
  const walk = modeButton(app, 'walk', 'Walk');
  const flyover = tool('flyover', 'Flyover', () => app.toggleFlyover());
  const legend = tool('legend', 'Legend', () => app.togglePanel('legend'), { key: 'L' });
  const more = h(
    'button',
    { class: 'icon-button glass toolbar__more', type: 'button', 'aria-label': 'More tools', onclick: () => app.togglePanel('menu') },
    icon('more'),
  );
  const root = h(
    'nav',
    { class: 'toolbar', 'aria-label': 'City tools' },
    h(
      'button',
      { class: 'toolbar__search glass', type: 'button', 'aria-label': 'Find a file', 'aria-haspopup': 'dialog', onclick: () => app.togglePanel('search') },
      icon('search'),
      h('span', {}, 'Find a file'),
      h('kbd', { 'aria-hidden': 'true' }, '/'),
    ),
    more,
    h(
      'div',
      { class: 'toolbar__rest' },
      h('div', { class: 'modes glass', role: 'group', 'aria-label': 'Camera' }, orbit, walk, flyover, tool('overview', 'Overview', () => app.resetView())),
      h(
        'div',
        { class: 'tools' },
        legend,
        tool('link', 'Copy link', () => void copyLink(app), { key: 'C' }),
        tool('help', 'Help', () => app.togglePanel('help'), { key: '?', props: { 'aria-haspopup': 'dialog' } }),
      ),
    ),
  );
  effect(() => (orbit.hidden = walk.hidden = !canWalk.value));
  effect(() => setAttribute(flyover, 'aria-pressed', app.flyover.value ? 'true' : 'false'));
  effect(() => {
    setAttribute(legend, 'aria-expanded', app.panel.value === 'legend' ? 'true' : 'false');
    setAttribute(more, 'aria-expanded', app.panel.value === 'menu' ? 'true' : 'false');
    root.dataset.open = String(app.panel.value === 'menu');
  });
  return root;
}

function tool(name: IconName, label: string, act: () => void, { key = '', props = {} }: { key?: string; props?: Record<string, string> } = {}): HTMLButtonElement {
  return h(
    'button',
    { class: 'tool', type: 'button', onclick: act, ...props },
    icon(name),
    h('span', { class: 'tool__label' }, label),
    key !== '' && h('kbd', { 'aria-hidden': 'true' }, key),
  );
}

/** One of the three ways to move is on: a flyover takes over from the other two. */
function modeButton(app: App, mode: CameraMode, label: string): HTMLButtonElement {
  const button = tool(mode, label, () => app.setMode(mode));
  effect(() => setAttribute(button, 'aria-pressed', app.mode.value === mode && !app.flyover.value ? 'true' : 'false'));
  return button;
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
