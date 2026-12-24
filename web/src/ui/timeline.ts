import type { App } from '../app/app';
import { SPEEDS } from '../app/clock';
import { formatDate, formatInt, plural } from '../app/format';
import type { CityModel } from '../app/model';
import { effect } from '../app/signal';
import { h, replaceChildren, setAttribute, setText, svg } from './dom';
import { icon } from './icons';

const PAGE = 10;
const LABEL_WIDTH = 42;

/**
 * The scrubber. It is linear in snapshots, which are evenly spaced by commit, so the years are
 * marked where they really fall instead of at even distances.
 */
export function createTimeline(app: App): HTMLElement {
  const { clock } = app;
  const play = h('button', { class: 'timeline__play', type: 'button', onclick: () => clock.toggle() });
  const date = h('span', { class: 'timeline__date' });
  const files = h('span', { class: 'timeline__files', title: 'Files standing at this date, of all that have a plot in this city' });
  const speed = h('button', {
    class: 'timeline__speed',
    type: 'button',
    onclick: () => (clock.speed.value = SPEEDS[(SPEEDS.indexOf(clock.speed.peek() as (typeof SPEEDS)[number]) + 1) % SPEEDS.length]),
  });
  const chart = h('div', { class: 'track__chart' });
  const years = h('div', { class: 'track__years', 'aria-hidden': 'true' });
  const head = h('div', { class: 'track__head' });
  const tip = h('div', { class: 'track__tip', hidden: true });
  const track = h('div', { class: 'track', role: 'slider', tabindex: 0, 'aria-label': 'Date' }, chart, years, head, tip);
  const alone = h('p', { class: 'timeline__alone' }, 'This repo has a single snapshot, so there is no history to play.');
  const root = h(
    'section',
    { class: 'timeline glass', 'aria-label': 'Timeline' },
    play,
    h('div', { class: 'timeline__now' }, date, files),
    track,
    speed,
    alone,
  );

  let played: SVGSVGElement | null = null;
  const place = (t: number, count: number): string => `${((t + 0.5) / count) * 100}%`;

  effect(() => {
    const model = app.model.value;
    if (!model) return;
    const single = model.city.snapshotCount < 2;
    played = drawChart(chart, model);
    setAttribute(track, 'aria-valuemin', 1);
    setAttribute(track, 'aria-valuemax', model.city.snapshotCount);
    for (const part of [play, track, speed]) part.hidden = single;
    alone.hidden = !single;
    drawYears();
  });

  effect(() => {
    const model = app.model.value;
    if (!model) return;
    const count = model.city.snapshotCount;
    const at = place(clock.time.value, count);
    head.style.left = at;
    if (played) played.style.clipPath = `inset(0 calc(100% - ${at}) 0 0)`;
  });

  effect(() => {
    const model = app.model.value;
    if (!model) return;
    const snapshot = app.snapshot.value;
    const count = model.city.snapshotCount;
    setText(date, formatDate(model.time(snapshot)));
    setText(files, `${formatInt(model.standing(snapshot))} of ${plural(model.city.fileCount, 'file')}`);
    setAttribute(track, 'aria-valuenow', snapshot + 1);
    setAttribute(track, 'aria-valuetext', `${formatDate(model.time(snapshot))}, snapshot ${snapshot + 1} of ${count}`);
  });

  effect(() => {
    const playing = clock.playing.value;
    replaceChildren(play, icon(playing ? 'pause' : 'play'));
    setAttribute(play, 'aria-label', playing ? 'Pause' : 'Play history');
  });
  effect(() => {
    const label = clock.speed.value === 0.5 ? '½×' : `${clock.speed.value}×`;
    setText(speed, label);
    setAttribute(speed, 'aria-label', `Playback speed ${label}. Press to change`);
  });

  function drawYears(): void {
    const model = app.model.peek();
    if (!model) return;
    const width = track.clientWidth;
    const count = model.city.snapshotCount;
    let free = -Infinity;
    const marks = [];
    for (const { snapshot, year } of model.yearTicks()) {
      const x = ((snapshot + 0.5) / count) * width;
      const labelled = x >= free && x + LABEL_WIDTH <= width + 8;
      if (labelled) free = x + LABEL_WIDTH;
      marks.push(h('span', { class: labelled ? 'track__year' : 'track__year track__year--minor', style: `left:${place(snapshot, count)}` }, labelled && String(year)));
    }
    replaceChildren(years, ...marks);
  }
  new ResizeObserver(drawYears).observe(track);

  // Pointer

  const timeAt = (event: PointerEvent): number => {
    const box = track.getBoundingClientRect();
    return ((event.clientX - box.left) / box.width) * (clock.last + 1) - 0.5;
  };
  let dragging = false;
  track.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    dragging = true;
    track.setPointerCapture(event.pointerId);
    clock.scrub(timeAt(event));
  });
  track.addEventListener('pointermove', (event) => {
    if (dragging) clock.scrub(timeAt(event));
    if (event.pointerType === 'mouse') showTip(event);
  });
  const release = (): void => {
    if (!dragging) return;
    dragging = false;
    clock.seek(clock.time.peek());
  };
  track.addEventListener('pointerup', release);
  track.addEventListener('pointercancel', release);
  track.addEventListener('pointerleave', () => (tip.hidden = true));

  function showTip(event: PointerEvent): void {
    const model = app.model.peek();
    if (!model) return;
    const snapshot = Math.min(clock.last, Math.max(0, Math.round(timeAt(event))));
    const { edits, fixes } = model.activity();
    replaceChildren(
      tip,
      h('strong', {}, formatDate(model.time(snapshot))),
      h('span', {}, plural(edits[snapshot], 'file edit')),
      h('span', { class: 'track__tip-fixes' }, `${fixes[snapshot]} in bug fixes`),
    );
    tip.hidden = false;
    const box = track.getBoundingClientRect();
    const x = ((snapshot + 0.5) / (clock.last + 1)) * box.width;
    const half = tip.offsetWidth / 2;
    tip.style.transform = `translateX(${Math.min(box.width - 2 * half, Math.max(0, x - half))}px)`;
  }

  // Keyboard

  track.addEventListener('keydown', (event) => {
    const steps: Record<string, number> = {
      ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -PAGE, PageUp: PAGE, Home: -Infinity, End: Infinity,
    };
    const delta = steps[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (Number.isFinite(delta)) clock.step(delta);
    else clock.seek(delta < 0 ? 0 : clock.last);
  });

  return root;
}

/**
 * Edits stand on the line, the ones made by bug fixes hang below it, both on one cube-root scale:
 * a single mass reformat would otherwise flatten every other bar. The exact numbers are in the tip. Drawn twice, the bright copy
 * clipped at the playhead. Returns that copy.
 */
function drawChart(container: HTMLElement, model: CityModel): SVGSVGElement {
  const { edits, fixes } = model.activity();
  const up = Math.cbrt(edits.reduce((a, b) => Math.max(a, b), 0));
  const down = Math.cbrt(fixes.reduce((a, b) => Math.max(a, b), 0));
  const total = up + down || 1;
  // A handful of snapshots would otherwise turn the bars into slabs.
  const width = Math.min(0.76, edits.length * 0.025);
  const bars = (values: Float64Array, direction: 1 | -1): string => {
    let path = '';
    values.forEach((value, i) => {
      if (value > 0) path += `M${i + (1 - width) / 2} ${up}v${(-direction * Math.max(Math.cbrt(value), total * 0.03)).toFixed(3)}h${width}V${up}Z`;
    });
    return path;
  };
  const edited = bars(edits, 1);
  const fixed = bars(fixes, -1);
  const copy = (modifier: string): SVGSVGElement =>
    svg(
      'svg',
      { class: `bars ${modifier}`, viewBox: `0 0 ${edits.length} ${total}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      svg('path', { class: 'bars__edits', d: edited }),
      svg('path', { class: 'bars__fixes', d: fixed }),
    );
  const bright = copy('bars--played');
  replaceChildren(container, copy('bars--ahead'), bright);
  return bright;
}
