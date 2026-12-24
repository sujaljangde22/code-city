import type { App } from '../app/app';
import { plural } from '../app/format';
import { effect, signal } from '../app/signal';
import { preferences } from '../app/storage';
import { h, replaceChildren, setText, type Child } from './dom';
import { icon } from './icons';

/** Follows the pointer from its own events, so it never waits for the picking pass that fills it. */
export function createTooltip(app: App): HTMLElement {
  const name = h('strong');
  const detail = h('span');
  const root = h('div', { class: 'tooltip', 'aria-hidden': 'true', hidden: true }, name, detail);
  let x = 0;
  let y = 0;
  let size = { width: 0, height: 0 };
  const place = (): void => {
    const left = x + 16 + size.width > window.innerWidth ? x - 12 - size.width : x + 16;
    const top = y + 20 + size.height > window.innerHeight ? y - 12 - size.height : y + 20;
    root.style.transform = `translate(${left}px, ${top}px)`;
  };
  window.addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerType === 'touch') return;
      ({ clientX: x, clientY: y } = event);
      if (!root.hidden) place();
    },
    { passive: true },
  );
  effect(() => {
    const model = app.model.value;
    const file = app.hovered.value;
    root.hidden = !model || file === null;
    if (!model || file === null) return;
    const snapshot = app.snapshot.value;
    const facts = model.sizeAt(file, snapshot);
    const { fixes } = model.activityUpTo(file, snapshot);
    setText(name, model.pathAt(file, snapshot));
    setText(detail, facts ? `${plural(facts.loc, 'line')}${fixes > 0 ? `, ${plural(fixes, 'bug fix', 'bug fixes')}` : ''}` : 'Not here at this date');
    size = { width: root.offsetWidth, height: root.offsetHeight };
    // On foot the pointer is captured and the middle of the view does the pointing.
    if (document.pointerLockElement) ({ x, y } = app.hoveredAt);
    place();
  });
  return root;
}

/** Marks the middle of the view while the pointer is captured, because that is what a click selects. */
export function createReticle(): HTMLElement {
  const root = h('div', { class: 'reticle', 'aria-hidden': 'true', hidden: true });
  document.addEventListener('pointerlockchange', () => (root.hidden = document.pointerLockElement === null));
  return root;
}

const TOAST_MS = 6000;

export function createToast(app: App): HTMLElement {
  const root = h('div', { class: 'toast', role: 'status' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  effect(() => {
    const message = app.toast.value;
    clearTimeout(timer);
    setText(root, message?.text ?? '');
    root.classList.toggle('is-shown', message !== null);
    if (message) timer = setTimeout(() => (app.toast.value = null), TOAST_MS);
  });
  return root;
}

/** Says what a sighted visitor sees happen: a city opening, and a building being selected. */
export function createAnnouncer(app: App): HTMLElement {
  const root = h('p', { class: 'visually-hidden', role: 'status' });
  effect(() => {
    const model = app.model.value;
    const file = app.selected.value;
    if (!model || app.screen.value.kind !== 'exploring') {
      setText(root, '');
      return;
    }
    if (file === null) {
      setText(root, `${model.repo} is open, with ${plural(model.city.fileCount, 'file')}.`);
      return;
    }
    const size = model.sizeAt(file, app.snapshot.peek());
    setText(root, `Selected ${model.path(file)}, ${size ? plural(size.loc, 'line') : 'not in the city at this date'}.`);
  });
  return root;
}

const HINT_MS = 8000;

/**
 * One line about what can be done right now. In a visitor's first city it says how to move, until they do;
 * after that it only speaks when walking or a flyover starts.
 */
export function createHint(app: App, canvas: HTMLElement, hasKeyboard: () => boolean): HTMLElement {
  const text = h('span');
  const close = h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Close hint', onclick: () => (fresh.value = false) }, icon('close'));
  const root = h('div', { class: 'hint glass', role: 'status', hidden: true }, text, close);
  const fresh = signal(preferences.get('moved') !== 'yes');
  let timer: ReturnType<typeof setTimeout> | undefined;

  const moved = (): void => {
    if (app.screen.peek().kind === 'exploring') fresh.value = false;
  };
  canvas.addEventListener('wheel', moved, { passive: true });
  canvas.addEventListener('pointermove', (event) => event.buttons > 0 && moved());
  effect(() => {
    if (app.selected.value !== null) moved();
  });
  effect(() => {
    if (!fresh.value) preferences.set('moved', 'yes');
  });

  effect(() => {
    clearTimeout(timer);
    const words = hintFor(app, fresh.value, hasKeyboard());
    root.hidden = words === null || app.toast.value !== null;
    if (words === null) return;
    replaceChildren(text, ...words);
    const passing = app.flyover.value || app.mode.value === 'walk';
    close.hidden = passing;
    if (passing) timer = setTimeout(() => (root.hidden = true), HINT_MS);
  });
  return root;
}

function hintFor(app: App, fresh: boolean, keyboard: boolean): Child[] | null {
  if (app.screen.value.kind !== 'exploring') return null;
  const keys = (...names: string[]): HTMLElement[] => names.map((name) => h('kbd', {}, name));
  if (app.flyover.value) return keyboard ? [...keys('Esc'), ' ends the flyover'] : ['Press Flyover again to stop'];
  if (app.mode.value === 'walk') return [...keys('W', 'A', 'S', 'D'), ' to walk, move the mouse to look, ', ...keys('V'), ' to go back up'];
  if (!fresh) return null;
  return [
    keyboard
      ? 'Drag to turn, scroll to come closer, click a building to read its history'
      : 'Every building is a file. Drag to turn, pinch to come closer, tap one to read its history',
  ];
}

export function createContextLost(app: App): HTMLElement {
  const root = h(
    'div',
    { class: 'blocker', role: 'alertdialog', 'aria-labelledby': 'lost-title', hidden: true },
    h('h2', { id: 'lost-title' }, 'The graphics card stopped drawing'),
    h('p', {}, 'The browser took the 3D view away, usually because memory ran out. It may come back by itself. If it does not, reload to return to where you were.'),
    h('button', { class: 'button button--primary', type: 'button', onclick: () => window.location.reload() }, 'Reload'),
  );
  effect(() => {
    root.hidden = !app.contextLost.value;
    if (app.contextLost.value) root.querySelector('button')?.focus();
  });
  return root;
}
