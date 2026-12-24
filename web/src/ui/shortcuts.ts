import type { App } from '../app/app';
import { copyLink } from './hud';

/** Page-wide keys while exploring. W, A, S, D and the arrows belong to the camera. */
export function bindShortcuts(app: App): void {
  const actions: Record<string, () => void> = {
    '/': () => app.togglePanel('search'),
    ' ': () => app.clock.toggle(),
    ',': () => app.clock.step(-1),
    '.': () => app.clock.step(1),
    '[': () => app.clock.changeSpeed(-1),
    ']': () => app.clock.changeSpeed(1),
    o: () => app.resetView(),
    v: () => app.setMode(app.mode.peek() === 'orbit' ? 'walk' : 'orbit'),
    f: () => app.toggleFlyover(),
    c: () => void copyLink(app),
    l: () => app.togglePanel('legend'),
    i: () => app.togglePanel('facts'),
    '?': () => app.togglePanel('help'),
  };

  window.addEventListener('keydown', (event) => {
    if (app.screen.peek().kind !== 'exploring' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    // An open dialog handles its own keys, Escape included.
    if (document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape') {
      escape(app);
      return;
    }
    const target = event.target as HTMLElement;
    if (!app.shortcutsEnabled.peek() || target.closest('input, textarea, select')) return;
    // Space presses the focused control.
    if (event.key === ' ' && target.closest('button, a, summary')) return;
    const action = actions[event.key.length === 1 ? event.key.toLowerCase() : event.key];
    if (!action) return;
    event.preventDefault();
    if (!event.repeat || event.key === ',' || event.key === '.') action();
  });
}

/** Undoes the most recent kind of thing first. */
function escape(app: App): void {
  if (app.flyover.peek()) app.toggleFlyover();
  else if (app.panel.peek() !== null) app.panel.value = null;
  else if (app.selected.peek() !== null) app.select(null);
  else if (app.mode.peek() === 'walk') app.setMode('orbit');
}
