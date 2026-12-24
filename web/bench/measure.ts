/** Measurements taken inside the page. */
import { decodeCity } from '../src/data/decode';
import type { CityView } from '../src/render/CityView';
import type { City } from '../src/types';
import { encodeCity } from './encode';
import { syntheticCity } from './synthetic';

export type Scenario = 'orbit' | 'playback' | 'walk' | 'pick' | 'everything';
export interface Sample {
  scenario: Scenario;
  frameMedian: number;
  frameP95: number;
  gpuMedian: number | null;
  gpuP95: number | null;
  drawCalls: number;
  triangles: number;
  picks: number;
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
const WARM_UP = 10;
const STEP = 1 / 60; // seconds of city time per frame, however long the frame takes
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const quantile = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];

export class Meter {
  private city: City | null = null;

  constructor(private readonly view: CityView, private readonly canvas: HTMLCanvasElement) {}

  describeGpu(): { renderer: string; vendor: string; timer: boolean } {
    const gl = this.canvas.getContext('webgl2')!;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
      vendor: String(gl.getParameter(info ? info.UNMASKED_VENDOR_WEBGL : gl.VENDOR)),
      timer: gl.getExtension('EXT_disjoint_timer_query_webgl2') !== null,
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

  async measureFrames(scenario: Scenario, frames: number): Promise<Sample> {
    const { view } = this;
    const city = this.city!;
    const last = city.snapshotCount - 1;
    const all = scenario === 'everything';
    view.select(all ? busiest(city) : null);
    view.setMode(scenario === 'walk' ? 'walk' : 'orbit');
    view.setTime(last);
    if (scenario !== 'walk') view.overview();
    // The roads come from the worker; then let every rise, blend and fade finish.
    await pause(all ? 150 : 0);
    for (let i = 0; i < 32; i++) view.step(0.1);

    const times: number[] = [];
    const gpu: number[] = [];
    let picks = 0;
    let drawCalls = 0;
    let triangles = 0;
    const stop = view.on('hover', () => picks++);
    if (scenario === 'walk') window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    for (let i = 0; i < WARM_UP + frames; i++) {
      if (scenario === 'orbit' || scenario === 'pick' || all) view.turn(0.02);
      if (scenario === 'playback' || all) view.setTime((i / (WARM_UP + frames)) * last);
      if (scenario === 'pick' || all) {
        const x = innerWidth * (0.3 + 0.4 * Math.abs(Math.sin(i * 0.37)));
        const y = innerHeight * (0.45 + 0.3 * Math.abs(Math.cos(i * 0.23)));
        this.canvas.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, pointerId: 1, bubbles: true }));
      }
      const elapsed = view.step(STEP);
      // Fences and timer queries only report back between two tasks.
      await pause(0);
      if (i < WARM_UP) continue;
      times.push(elapsed);
      const stats = view.stats();
      if (stats.gpuMs !== null) gpu.push(stats.gpuMs);
      // Not every frame has a shadow or picking pass; report the fullest one.
      drawCalls = Math.max(drawCalls, stats.drawCalls);
      triangles = Math.max(triangles, stats.triangles);
    }
    if (scenario === 'walk') window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
    this.canvas.dispatchEvent(new PointerEvent('pointerleave'));
    stop();
    times.sort((a, b) => a - b);
    gpu.sort((a, b) => a - b);
    return {
      scenario, frameMedian: quantile(times, 0.5), frameP95: quantile(times, 0.95),
      gpuMedian: gpu.length > 0 ? quantile(gpu, 0.5) : null, gpuP95: gpu.length > 0 ? quantile(gpu, 0.95) : null, drawCalls, triangles, picks,
    };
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
