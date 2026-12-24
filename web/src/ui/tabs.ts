import { formatInt } from '../app/format';
import { h, replaceChildren, setAttribute, uniqueId } from './dom';

/** Panels of which one shows at a time. The arrow keys move between their tabs, as in any tab list. */
export function createTabs(label: string, parts: { name: string; panel: HTMLElement }[]) {
  const counts = parts.map(() => 0);
  let chosen = 0;
  /** What the visitor pressed last. */
  let wanted = 0;
  const tabs = parts.map(({ name, panel }, i) => {
    panel.id ||= uniqueId('panel');
    const tab = h('button', { class: 'tab', type: 'button', role: 'tab', id: uniqueId('tab'), 'aria-controls': panel.id, onclick: () => choose((wanted = i)) }, name);
    setAttribute(panel, 'role', 'tabpanel');
    setAttribute(panel, 'aria-labelledby', tab.id);
    return tab;
  });
  const list = h('div', { class: 'tabs', role: 'tablist', 'aria-label': label }, ...tabs);

  function choose(next: number): void {
    chosen = next;
    tabs.forEach((tab, i) => {
      setAttribute(tab, 'aria-selected', i === chosen ? 'true' : 'false');
      tab.tabIndex = i === chosen ? 0 : -1;
      parts[i].panel.hidden = i !== chosen;
    });
  }
  list.addEventListener('keydown', (event) => {
    const last = tabs.length - 1;
    const next = { ArrowRight: chosen === last ? 0 : chosen + 1, ArrowLeft: chosen === 0 ? last : chosen - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    choose((wanted = next));
    tabs[next].focus();
  });
  choose(0);

  return {
    list,
    panels: parts.map(({ panel }) => panel),
    count(i: number, n: number): void {
      if (counts[i] === n && tabs[i].childElementCount > 0) return;
      counts[i] = n;
      replaceChildren(tabs[i], parts[i].name, ' ', h('span', { class: 'count' }, formatInt(n)));
    },
    /** Shows the panel the visitor chose last, or the first that has something to say when that one has not. */
    settle(): void {
      const full = counts[wanted] > 0 ? wanted : counts.findIndex((n) => n > 0);
      choose(full >= 0 ? full : wanted);
    },
  };
}
