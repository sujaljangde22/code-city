/**
 * `npm run bench`: renderer benchmarks in the installed Google Chrome, on SYNTHETIC cities and on the real ones in
 * public/cities. Writes docs/benchmarks/renderer.json and renderer.md. Refuses to report a software renderer.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, release, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from '@playwright/test';
import type { Bench } from './page';
import type { Load, Paced, Sample } from './measure';
import { serve } from './serve.ts';

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(WEB, '..');
const CITIES = path.join(WEB, 'public', 'cities');
const OUT = path.join(ROOT, 'docs', 'benchmarks');
const VIEWPORT = { width: 1920, height: 1080 };
const SYNTHETIC = [1000, 5000, 10_000];
const ROUNDS = 4;
const FRAMES = 40; // per round
/** The largest cities also run at the display's own rate. */
const PACED: { city: string; source: { files: number } | { url: string } }[] = [
  { city: 'synthetic, 10,000 files', source: { files: 10_000 } },
  { city: 'django/django', source: { url: '/bench-city/django__django.bin' } },
];
const PACED_SECONDS = 4;
const UNCAPPED = ['--disable-frame-rate-limit', '--disable-gpu-vsync'];

declare global {
  interface Window { bench: Bench }
}

interface Row { city: string; synthetic: boolean; load: Load; samples: Sample[] }
interface PacedRow { city: string; samples: Paced[] }

function realCities(): string[] {
  if (!existsSync(CITIES)) return [];
  return readdirSync(CITIES).filter((name) => name.endsWith('.bin')).sort();
}

async function measure(page: Page, source: { files: number } | { url: string }): Promise<Omit<Row, 'city' | 'synthetic'>> {
  const load = await page.evaluate((s) => window.bench.measureLoad(s), source);
  const samples = await page.evaluate(([rounds, frames]) => window.bench.measureFrames(rounds, frames), [ROUNDS, FRAMES] as const);
  return { load, samples };
}

const launch = (flags: string[]): Promise<Browser> => chromium.launch({
  channel: 'chrome',
  headless: !process.argv.includes('--headed'),
  args: [...flags, '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])],
});

/** The page with the bench on it, in a browser of its own. */
async function withPage<T>(origin: string, flags: string[], use: (page: Page, browser: Browser) => Promise<T>): Promise<T> {
  const browser = await launch(flags);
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
    const result = await use(page, browser);
    if (errors.length > 0) throw new Error(`the page reported errors: ${errors.join('; ')}`);
    return result;
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const started = performance.now();
  const loadAverage = Number(loadavg()[0].toFixed(1));
  const { origin, close } = await serve();
  try {
    const measured = await withPage(origin, UNCAPPED, async (page, browser) => {
      const gpu = await page.evaluate(() => window.bench.describeGpu());
      console.log(`GPU: ${gpu.renderer}`);
      if (gpu.software) {
        throw new Error(`"${gpu.renderer}" is a software renderer; these would not be GPU results.`);
      }
      const rows: Row[] = [];
      for (const files of SYNTHETIC) rows.push({ city: `synthetic, ${files.toLocaleString('en')} files`, synthetic: true, ...(await measure(page, { files })) });
      for (const name of realCities()) {
        rows.push({ city: name.replace('.bin', '').replace('__', '/'), synthetic: false, ...(await measure(page, { url: `/bench-city/${name}` })) });
      }
      return { gpu, browser: `Chrome ${browser.version()}`, rows };
    });
    const paced = await withPage(origin, [], async (page) => {
      const rows: PacedRow[] = [];
      for (const { city, source } of PACED) rows.push({ city, samples: await page.evaluate(([s, n]) => window.bench.measurePaced(s, n), [source, PACED_SECONDS] as const) });
      return rows;
    });
    const report = {
      date: new Date().toISOString(),
      machine: { cpu: cpus()[0].model, memoryGb: Math.round(totalmem() / 2 ** 30), os: `${process.platform} ${release()}`, loadAverage },
      viewport: VIEWPORT,
      rounds: ROUNDS,
      framesPerRound: FRAMES,
      ...measured,
      paced,
    };
    mkdirSync(OUT, { recursive: true });
    writeFileSync(path.join(OUT, 'renderer.json'), `${JSON.stringify(report, null, 1)}\n`);
    writeFileSync(path.join(OUT, 'renderer.md'), markdown(report));
    console.log(table(report.rows));
    console.log(pacedTable(paced));
    console.log(`\n${((performance.now() - started) / 1000).toFixed(0)} s; written to docs/benchmarks/renderer.{json,md}`);
  } finally {
    await close();
  }
}

const ms = (value: number): string => value.toFixed(2);

function table(rows: readonly Row[]): string {
  const lines = ['| city | scenario | frame median ms | frame p95 ms | draw calls | triangles |', '|---|---|--:|--:|--:|--:|'];
  for (const { city, samples } of rows) {
    for (const s of samples) {
      lines.push(`| ${city} | ${s.scenario} | ${ms(s.frameMedian)} | ${ms(s.frameP95)} | ${s.drawCalls} | ${s.triangles.toLocaleString('en')} |`);
    }
  }
  return lines.join('\n');
}

function pacedTable(rows: readonly PacedRow[]): string {
  const lines = ['| city | scenario | frames | interval median ms | interval p95 ms | late frames |', '|---|---|--:|--:|--:|--:|'];
  for (const { city, samples } of rows) {
    for (const s of samples) lines.push(`| ${city} | ${s.scenario} | ${s.frames} | ${ms(s.intervalMedian)} | ${ms(s.intervalP95)} | ${s.late} |`);
  }
  return lines.join('\n');
}

function markdown(report: {
  date: string; machine: { cpu: string; memoryGb: number; os: string; loadAverage: number }; browser: string; gpu: { renderer: string };
  viewport: typeof VIEWPORT; rounds: number; framesPerRound: number; rows: Row[]; paced: PacedRow[];
}): string {
  const { machine, rows } = report;
  const loads = rows.map(({ city, load }) =>
    `| ${city} | ${load.files.toLocaleString('en')} | ${(load.bytes / 1024).toFixed(0)} | ${ms(load.decodeMs)} | ${ms(load.layoutMs)} | ${ms(load.expandMs)} | ${ms(load.totalMs)} | ${ms(load.longestTaskMs)} | ${(load.textureBytes / 2 ** 20).toFixed(1)} | ${load.heapMb === null ? 'n/a' : load.heapMb.toFixed(1)} |`);
  return `# Renderer benchmarks

Written by \`npm run bench\` (in \`web/\`) on ${report.date.slice(0, 10)}. Do not edit by hand.

- ${machine.cpu}, ${machine.memoryGb} GB, ${machine.os}, ${report.browser}
- GPU as reported by the driver: \`${report.gpu.renderer}\`
- ${report.viewport.width} x ${report.viewport.height}, one device pixel per CSS pixel, quality tier pinned to "high"
- Load average when it started: ${machine.loadAverage} on ${cpus().length} cores. Other work on the machine makes every number here worse
- Cities called *synthetic* are generated (\`web/bench/synthetic.ts\`); the others are real repositories

## What a frame costs

**Frame** is the time from the first line of the frame's JavaScript until the GPU has finished its last pixel, forced by
reading one pixel back. In the app CPU and GPU overlap, so this is an upper bound for what a frame costs. 60 frames a
second need less than 16.67 ms.

A GPU slows its clock down as soon as it has nothing to do, and the same frame then takes up to twice as long. So frames
are drawn back to back without a pause, each turn starts with uncounted frames until the clock is up, and the scenarios
take turns: ${report.rounds} rounds of ${report.framesPerRound} frames each. An earlier version of this page paused between frames and measured each scenario
once. Its numbers were mostly the clock's and cannot be compared with these. GPU timer queries are left out for the same
reason: they count time at whatever clock the GPU happens to run.

Small cities still show single slow frames, in other scenarios on every run and up to 23 ms, while the large ones stay even. On
24 December 2026 vuejs/core was no worse after 12 other cities than in a new browser, so nothing piles up. The likely reason is
the same clock, which a small city does not keep busy; that was not proven. In the app's own loop, three runs with vuejs/core had
no late frame in 3,615.

| scenario | what happens |
|---|---|
| orbit | the camera circles the city |
| playback | the camera is still, time runs through all snapshots (shadows are redrawn every frame) |
| walk | running along a street at eye level |
| pick | orbiting while asking for the building under a moving cursor as often as possible |
| everything | orbiting, playback, picking and a selected file with its roads and tunnels |

${table(rows)}

## At the display's rate

The app's own loop, ${PACED_SECONDS} seconds per scenario. *Interval* is the time between two frames on screen; a frame is *late* when it
comes at least half a period after its turn.

${pacedTable(report.paced)}

## Loading

Decoding runs on the main thread, layout and expansion in a worker. *Longest task* is the longest time the main thread
was blocked while the city was loading. *Texture* is the state texture; *heap* is the page's JavaScript heap afterwards.

| city | files | file KB | decode ms | layout ms | expand ms | until ready ms | longest task ms | texture MB | heap MB |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
${loads.join('\n')}
`;
}

await main();
