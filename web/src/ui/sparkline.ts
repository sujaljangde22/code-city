import type { App } from '../app/app';
import { formatDate, formatYear, plural } from '../app/format';
import { effect } from '../app/signal';
import { h, replaceChildren, setText, svg } from './dom';

/** Lines of the selected file over the whole history, on the same axis as the timeline. Pointing at it reads it out. */
export function createSparkline(app: App): HTMLElement {
  const title = h('span');
  const reading = h('span', { class: 'spark__reading' });
  const chart = h('div', { class: 'spark__chart' });
  const marker = h('div', { class: 'spark__marker' });
  const cursor = h('div', { class: 'spark__cursor', hidden: true });
  const plot = h('div', { class: 'spark__plot' }, chart, marker, cursor);
  const root = h('figure', { class: 'spark' }, h('figcaption', {}, title, reading), plot);
  let series: Float64Array = new Float64Array(0);
  let largest = '';

  effect(() => {
    const model = app.model.value;
    const file = app.selected.value;
    if (!model || file === null) return;
    series = model.sizeSeries(file);
    const count = series.length;
    let top = 0;
    for (const value of series) if (value > top) top = value;
    root.hidden = count < 2 || series.every(Number.isNaN);
    const [first, last] = [formatYear(model.time(0)), formatYear(model.time(model.lastSnapshot))];
    setText(title, first === last ? `Size in ${first}` : `Size since ${first}`);
    largest = `largest ${plural(top, 'line')}`;
    setText(reading, largest);
    cursor.hidden = true;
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

  plot.addEventListener('pointermove', (event) => {
    const model = app.model.peek();
    if (!model || series.length === 0) return;
    const box = plot.getBoundingClientRect();
    const at = Math.min(series.length - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * series.length)));
    cursor.hidden = false;
    cursor.style.left = `${((at + 0.5) / series.length) * 100}%`;
    setText(reading, `${Number.isNaN(series[at]) ? 'not there' : plural(series[at], 'line')}, ${formatDate(model.time(at))}`);
  });
  plot.addEventListener('pointerleave', () => {
    cursor.hidden = true;
    setText(reading, largest);
  });
  return root;
}
