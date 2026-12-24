/**
 * `npm run bench`: renderer benchmarks in the installed Google Chrome, on SYNTHETIC cities and on the real ones in
 * .cache/cities. Writes docs/benchmarks/renderer.json and renderer.md. Refuses to report a software renderer.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, release, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';
import type { Bench } from './page';
import type { Load, Sample, Scenario } from './measure';
import { serve } from './serve.ts';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(WEB, '..');
const CITIES = path.join(ROOT, '.cache', 'cities');
const OUT = path.join(ROOT, 'docs', 'benchmarks');
const VIEWPORT = { width: 1920, height: 1080 };
const SCENARIOS: Scenario[] = ['orbit', 'playback', 'walk', 'pick', 'everything'];
const SYNTHETIC = [1000, 5000, 10_000];
const FRAMES = 60;

declare global {
  interface Window { bench: Bench }
}

interface Row { city: string; synthetic: boolean; load: Load; samples: Sample[] }

function realCities(): string[] {
  if (!existsSync(CITIES)) return [];
  return readdirSync(CITIES).filter((name) => name.endsWith('.bin')).sort();
}

async function measure(page: Page, source: { files: number } | { url: string }): Promise<Omit<Row, 'city' | 'synthetic'>> {
  const load = await page.evaluate((s) => window.bench.measureLoad(s), source);
  const samples: Sample[] = [];
  for (const scenario of SCENARIOS) {
    samples.push(await page.evaluate(([s, n]) => window.bench.measureFrames(s, n), [scenario, FRAMES] as const));
  }
  return { load, samples };
}

async function main(): Promise<void> {
  const started = performance.now();
  const loadAverage = Number(loadavg()[0].toFixed(1));
  const { origin, close } = await serve();
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: !process.argv.includes('--headed'),
    args: ['--disable-frame-rate-limit', '--disable-gpu-vsync', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
  });
  try {
    const page = await browser.newPage({ viewport: VIEWPORT, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    // Real cities are read from disk; the page itself never leaves this machine.
    await page.route('**/bench-city/*', (route) => {
      const name = path.basename(new URL(route.request().url()).pathname);
      return route.fulfill({ body: readFileSync(path.join(CITIES, name)), contentType: 'application/octet-stream' });
    });
    await page.goto(new URL('bench.html', origin).href);
    await page.waitForSelector('body[data-ready]');
    const gpu = await page.evaluate(() => window.bench.describeGpu());
    console.log(`GPU: ${gpu.renderer}`);
    if (/swiftshader|llvmpipe|software|basic render/i.test(gpu.renderer)) {
      throw new Error(`"${gpu.renderer}" is a software renderer; these would not be GPU results.`);
    }
    const rows: Row[] = [];
    for (const files of SYNTHETIC) rows.push({ city: `synthetic, ${files.toLocaleString('en')} files`, synthetic: true, ...(await measure(page, { files })) });
    for (const name of realCities()) {
      rows.push({ city: name.replace('.bin', '').replace('__', '/'), synthetic: false, ...(await measure(page, { url: `/bench-city/${name}` })) });
    }
    if (errors.length > 0) throw new Error(`the page reported errors: ${errors.join('; ')}`);
    const report = {
      date: new Date().toISOString(),
      machine: { cpu: cpus()[0].model, memoryGb: Math.round(totalmem() / 2 ** 30), os: `${process.platform} ${release()}`, loadAverage },
      browser: `Chrome ${browser.version()}`,
      gpu,
      viewport: VIEWPORT,
      framesPerScenario: FRAMES,
      rows,
    };
    mkdirSync(OUT, { recursive: true });
    writeFileSync(path.join(OUT, 'renderer.json'), `${JSON.stringify(report, null, 1)}\n`);
    writeFileSync(path.join(OUT, 'renderer.md'), markdown(report));
    console.log(table(rows));
    console.log(`\n${((performance.now() - started) / 1000).toFixed(0)} s; written to docs/benchmarks/renderer.{json,md}`);
  } finally {
    await browser.close();
    await close();
  }
}

const ms = (value: number | null): string => (value === null ? 'n/a' : value.toFixed(2));

function table(rows: readonly Row[]): string {
  const lines = [
    '| city | scenario | frame median ms | frame p95 ms | GPU median ms | GPU p95 ms | draw calls | triangles |',
    '|---|---|--:|--:|--:|--:|--:|--:|',
  ];
  for (const { city, samples } of rows) {
    for (const s of samples) {
      lines.push(`| ${city} | ${s.scenario} | ${ms(s.frameMedian)} | ${ms(s.frameP95)} | ${ms(s.gpuMedian)} | ${ms(s.gpuP95)} | ${s.drawCalls} | ${s.triangles.toLocaleString('en')} |`);
    }
  }
  return lines.join('\n');
}

function markdown(report: {
  date: string; machine: { cpu: string; memoryGb: number; os: string; loadAverage: number }; browser: string; gpu: { renderer: string; timer: boolean }; viewport: typeof VIEWPORT; framesPerScenario: number; rows: Row[];
}): string {
  const { machine, rows } = report;
  const loads = rows.map(({ city, load }) =>
    `| ${city} | ${load.files.toLocaleString('en')} | ${(load.bytes / 1024).toFixed(0)} | ${ms(load.decodeMs)} | ${ms(load.layoutMs)} | ${ms(load.expandMs)} | ${ms(load.totalMs)} | ${ms(load.longestTaskMs)} | ${(load.textureBytes / 2 ** 20).toFixed(1)} | ${load.heapMb === null ? 'n/a' : load.heapMb.toFixed(1)} |`);
  return `# Renderer benchmarks

Written by \`npm run bench\` (in \`web/\`) on ${report.date.slice(0, 10)}. Do not edit by hand.

- ${machine.cpu}, ${machine.memoryGb} GB, ${machine.os}, ${report.browser}
- GPU as reported by the driver: \`${report.gpu.renderer}\`
- ${report.viewport.width} x ${report.viewport.height}, one device pixel per CSS pixel, quality tier pinned to "high"
- ${report.framesPerScenario} frames per scenario after a warm-up, one after the other, without waiting for the display
- Load average when it started: ${machine.loadAverage} on ${cpus().length} cores. Other work on the machine makes every number here worse
- Cities called *synthetic* are generated (\`web/bench/synthetic.ts\`); the others are real repositories

**Frame** is the time from the first line of the frame's JavaScript until the GPU has finished its last pixel, forced by
reading one pixel back. In the app CPU and GPU overlap, so this is an upper bound for what a frame costs. 60 frames a
second need less than 16.67 ms. **GPU** is ${report.gpu.timer ? '`EXT_disjoint_timer_query_webgl2` around all passes. It reports more than the whole frame took, probably by adding up work that overlaps, so use it to compare rows and not as a duration' : 'not available: this browser has no timer queries'}.

| scenario | what happens |
|---|---|
| orbit | the camera circles the city |
| playback | the camera is still, time runs through all snapshots (shadows are redrawn every frame) |
| walk | running along a street at eye level |
| pick | orbiting while asking for the building under a moving cursor as often as possible |
| everything | orbiting, playback, picking and a selected file with its roads and tunnels |

${table(rows)}

## Loading

Decoding runs on the main thread, layout and expansion in a worker. *Longest task* is the longest time the main thread
was blocked while the city was loading. *Texture* is the state texture; *heap* is the page's JavaScript heap afterwards.

| city | files | file KB | decode ms | layout ms | expand ms | until ready ms | longest task ms | texture MB | heap MB |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
${loads.join('\n')}
`;
}

await main();
