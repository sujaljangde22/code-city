import type { App, Panel } from '../app/app';
import { effect } from '../app/signal';
import { h, uniqueId, type Child } from './dom';
import { icon } from './icons';

/** Keeps a native modal dialog in step with the open panel: focus trap, Escape and focus return come with it. */
export function bindDialog(app: App, dialog: HTMLDialogElement, panel: Exclude<Panel, null>): void {
  effect(() => {
    const open = app.panel.value === panel;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (app.panel.peek() === panel) app.panel.value = null;
  });
  // The dialog's own box is covered by its content, so a click that lands on it was on the backdrop.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}

/** A titled board in the middle of the screen. */
export function createBoard(app: App, panel: Exclude<Panel, null>, title: string, body: Child): HTMLDialogElement {
  const id = uniqueId('board');
  const dialog = h(
    'dialog',
    { class: 'board glass', 'aria-labelledby': id },
    h(
      'div',
      { class: 'board__inner' },
      h('header', { class: 'board__header' }, h('h2', { id }, title), h('button', { class: 'icon-button', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() }, icon('close'))),
      body,
    ),
  );
  bindDialog(app, dialog, panel);
  return dialog;
}
