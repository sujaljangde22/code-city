/** Measurements taken inside the page. */
import { decodeCity } from '../src/data/decode';
import type { CityView } from '../src/render/CityView';
import { isSoftware } from '../src/render/quality';
import type { City } from '../src/types';
import { encodeCity } from './encode';
import { syntheticCity } from './synthetic';

export const SCENARIOS = ['orbit', 'playback', 'walk', 'pick', 'everything'] as const;
export type Scenario = (typeof SCENARIOS)[number];
export interface Sample {
  scenario: Scenario;
  frameMedian: number;
  frameP95: number;
  drawCalls: number;
  triangles: number;
  picks: number;
}
export interface Paced {
  scenario: Scenario;
  frames: number;
  intervalMedian: number;
  intervalP95: number;
  /** Frames that came at least half a display period late. */
  late: number;
}
export interface Load {
  files: number;
  bytes: number;
  decodeMs: number;
  layoutMs: number;
  expandMs: number;
  totalMs: number;
  longestTaskMs: number;
  textureBytes: number;
  heapMb: number | null;
}

const TIER = 3;
/**
 * A GPU lowers its clock within milliseconds of having nothing to do. The same frame then takes more than twice as long,
 * for up to 250 frames after a pause of 150 ms. So nothing pauses between the first and the last frame of a city, and
 * both the city and every turn of a scenario start with frames that are drawn but not counted.
 */
const WARM_UP = 60;
const FIRST_WARM_UP = 400;
const STEP = 1 / 60; // seconds of city time per frame, however long the frame takes
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** Lets fences and events through without giving the GPU time to rest, which a timer would. */
const yieldNow = (): Promise<void> => new Promise((resolve) => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => {
    port1.close();
    resolve();
  };
  port2.postMessage(null);
});
const nextFrame = (): Promise<number> => new Promise((resolve) => requestAnimationFrame(resolve));
const quantile = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];

export class Meter {
  private city: City | null = null;

  constructor(private readonly view: CityView, private readonly canvas: HTMLCanvasElement) {}

  describeGpu(): { renderer: string; vendor: string; software: boolean } {
    const gl = this.canvas.getContext('webgl2')!;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    return {
      renderer,
      software: isSoftware(renderer),
      vendor: String(gl.getParameter(info ? info.UNMASKED_VENDOR_WEBGL : gl.VENDOR)),
    };
  }

  async measureLoad(source: { files: number } | { url: string }): Promise<Load> {
    const buffer = 'url' in source ? await fetch(source.url).then((r) => r.arrayBuffer()) : encodeCity(syntheticCity(source));
    this.view.clear();
    this.view.pinQuality(TIER);
    this.view.takeOver();
    await pause(20);
    let longest = 0;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longest = Math.max(longest, entry.duration);
    });
    observer.observe({ type: 'longtask' });
    const t0 = performance.now();
    this.city = decodeCity(buffer);
    const t1 = performance.now();
    await this.view.setCity(this.city);
    this.view.step(STEP);
    const t2 = performance.now();
    this.view.setTime(this.city.snapshotCount - 1);
    await pause(100); // long tasks are reported a little later than they happen
    observer.disconnect();
    const { timings, textureBytes } = this.view.buildInfo()!;
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    return {
      files: this.city.fileCount, bytes: buffer.byteLength, decodeMs: t1 - t0, layoutMs: timings.layoutMs, expandMs: timings.expandMs,
      totalMs: t2 - t0, longestTaskMs: longest, textureBytes, heapMb: memory ? memory.usedJSHeapSize / 2 ** 20 : null,
    };
  }

  /**
   * What a frame costs when the GPU is kept busy. The scenarios take turns, so that a change in what else the machine is
   * doing hits all of them alike.
   */
  async measureFrames(rounds: number, frames: number): Promise<Sample[]> {
    const { view } = this;
    const results = SCENARIOS.map((scenario) => ({ scenario, times: [] as number[], drawCalls: 0, triangles: 0, picks: 0 }));
    for (let i = 0; i < FIRST_WARM_UP; i++) {
      view.step(STEP);
      await yieldNow();
    }
    for (let round = 0; round < rounds; round++) {
      for (const result of results) {
        const stop = view.on('hover', () => result.picks++);
        const finish = await this.prepare(result.scenario);
        for (let i = -WARM_UP; i < frames; i++) {
          this.drive(result.scenario, i, Math.max(0, i) / frames);
          const elapsed = view.step(STEP);
          await yieldNow();
          if (i < 0) continue;
          result.times.push(elapsed);
          // Not every frame has a shadow or picking pass; report the fullest one.
          const { drawCalls, triangles } = view.stats();
          result.drawCalls = Math.max(result.drawCalls, drawCalls);
          result.triangles = Math.max(result.triangles, triangles);
        }
        finish();
        stop();
      }
    }
    return results.map(({ times, ...rest }) => {
      times.sort((a, b) => a - b);
      return { ...rest, frameMedian: quantile(times, 0.5), frameP95: quantile(times, 0.95) };
    });
  }

  /** What a visitor gets: the app's own frame loop at the display's rate. Needs a page where nobody took over. */
  async measurePaced(source: { files: number } | { url: string }, seconds: number): Promise<Paced[]> {
    this.city = decodeCity('url' in source ? await fetch(source.url).then((r) => r.arrayBuffer()) : encodeCity(syntheticCity(source)));
    this.view.pinQuality(TIER);
    await this.view.setCity(this.city);
    const results: Paced[] = [];
    for (const scenario of SCENARIOS) {
      const finish = await this.prepare(scenario, 2500);
      const intervals: number[] = [];
      const start = await nextFrame();
      let last = start;
      for (let i = 0; last - start < seconds * 1000; i++) {
        this.drive(scenario, i, Math.min(1, (last - start) / (seconds * 1000)));
        const now = await nextFrame();
        intervals.push(now - last);
        last = now;
      }
      finish();
      intervals.sort((a, b) => a - b);
      const intervalMedian = quantile(intervals, 0.5);
      results.push({
        scenario, frames: intervals.length, intervalMedian, intervalP95: quantile(intervals, 0.95),
        late: intervals.filter((t) => t > intervalMedian * 1.5).length,
      });
    }
    return results;
  }

  /** Set the scene, and with `settle` = 0 also draw until every rise, blend and fade has finished. Returns the clean-up. */
  private async prepare(scenario: Scenario, settle = 0): Promise<() => void> {
    const { view } = this;
    const city = this.city!;
    const all = scenario === 'everything';
    view.select(all ? busiest(city) : null);
    view.setMode(scenario === 'walk' ? 'walk' : 'orbit');
    view.setTime(city.snapshotCount - 1);
    if (scenario !== 'walk') view.overview();
    if (settle > 0) await pause(settle);
    else {
      for (const end = performance.now() + (all ? 150 : 0); performance.now() < end;) { // the roads come from the worker
        view.step(STEP);
        await yieldNow();
      }
      for (let i = 0; i < 32; i++) view.step(0.1);
    }
    if (scenario === 'walk') window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    return () => {
      if (scenario === 'walk') window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
      this.canvas.dispatchEvent(new PointerEvent('pointerleave'));
    };
  }

  /** What happens before frame `i`, with `progress` 0..1 through the measurement. */
  private drive(scenario: Scenario, i: number, progress: number): void {
    const all = scenario === 'everything';
    if (scenario === 'orbit' || scenario === 'pick' || all) this.view.turn(0.02);
    if (scenario === 'playback' || all) this.view.setTime(progress * (this.city!.snapshotCount - 1));
    if (scenario !== 'pick' && !all) return;
    const x = innerWidth * (0.3 + 0.4 * Math.abs(Math.sin(i * 0.37)));
    const y = innerHeight * (0.45 + 0.3 * Math.abs(Math.cos(i * 0.23)));
    this.canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, pointerId: 1, bubbles: true }));
  }
}

/** The living file with most links, so that roads and tunnels are really drawn. */
function busiest(city: City): number {
  const links = new Uint32Array(city.fileCount);
  for (const side of [city.imports.src, city.imports.dst]) for (const file of side) links[file]++;
  for (let p = 0; p < city.coupling.a.length; p++) {
    if (city.coupling.kind[p] !== 1) continue;
    links[city.coupling.a[p]] += 3;
    links[city.coupling.b[p]] += 3;
  }
  let best = 0;
  for (let i = 0; i < links.length; i++) if ((city.files.flags[i] & 1) !== 0 && links[i] > links[best]) best = i;
  return best;
}
