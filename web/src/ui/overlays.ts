import type { App } from '../app/app';
import { plural } from '../app/format';
import { effect } from '../app/signal';
import { h, setText } from './dom';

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

/** How to move, shown when walking starts; how to stop, shown during a flyover. */
export function createHint(app: App, hasKeyboard: () => boolean): HTMLElement {
  const root = h('p', { class: 'hint', hidden: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  effect(() => {
    clearTimeout(timer);
    const exploring = app.screen.value.kind === 'exploring';
    const walking = app.mode.value === 'walk';
    const flying = app.flyover.value;
    root.hidden = !exploring || (!walking && !flying);
    if (root.hidden) return;
    root.replaceChildren(
      ...(flying
        ? hasKeyboard()
          ? [h('kbd', {}, 'Esc'), ' ends the flyover']
          : ['Press Flyover again to stop']
        : [h('kbd', {}, 'W'), h('kbd', {}, 'A'), h('kbd', {}, 'S'), h('kbd', {}, 'D'), ' to walk, move the mouse to look, ', h('kbd', {}, 'V'), ' to go back up']),
    );
    timer = setTimeout(() => (root.hidden = true), 8000);
  });
  return root;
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
