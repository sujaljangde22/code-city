/** CityView in a real browser. Motion is reduced, so equal states must give equal pictures. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { Bench } from '../../bench/page';
import { serve } from '../../bench/serve';

declare global {
  interface Window { bench: Bench }
}

const fixture = (name: string): string => readFileSync(fileURLToPath(new URL(`../data/${name}.ccty`, import.meta.url))).toString('base64');

let site: Awaited<ReturnType<typeof serve>>;
let problems: string[] = [];
test.beforeAll(async () => {
  site = await serve();
});
test.afterAll(() => site.close());

test.beforeEach(async ({ page }) => {
  problems = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') problems.push(message.text());
  });
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(new URL('bench.html', site.origin).href);
  await page.waitForSelector('body[data-ready]');
});
test.afterEach(() => expect(problems).toEqual([]));

const load = (page: Page, files: number): Promise<void> => page.evaluate(async (n) => {
  window.bench.city = await window.bench.load({ files: n, snapshots: 40 });
}, files);
/** Long enough for signs to settle; everything else jumps when motion is reduced. */
const settle = (page: Page): Promise<void> => page.waitForTimeout(900);
/** The picture once it has stopped changing, however long a busy machine takes to get there. */
async function stillPicture(page: Page): Promise<Buffer> {
  await settle(page);
  let picture = await page.screenshot();
  for (let i = 0; i < 20; i++) {
    const next = await page.screenshot();
    if (next.equals(picture)) return next;
    picture = next;
  }
  throw new Error('the picture never came to rest');
}
const memory = (page: Page): Promise<{ geometries: number; textures: number }> => page.evaluate(() => window.bench.view.memory());

test('scrubbing away and back gives the same picture, also between snapshots', async ({ page }) => {
  await load(page, 400);
  await page.evaluate(() => window.bench.view.setTime(17.4));
  const before = await stillPicture(page);
  await page.evaluate(() => window.bench.view.setTime(33.8));
  expect((await stillPicture(page)).equals(before)).toBe(false);
  await page.evaluate(() => window.bench.view.setTime(17.4));
  expect((await stillPicture(page)).equals(before)).toBe(true);
});

test('shadows do not remember from where they were cast', async ({ page }) => {
  await load(page, 400);
  /** Moving the camera leaves the shadows alone; moving through time casts them again. */
  const look = (from: 'hill' | 'street', time?: number): Promise<void> => page.evaluate(({ from, time }) => {
    const { view } = window.bench;
    view.setCamera({ mode: 'orbit', position: from === 'hill' ? [160, 190, 330] : [20, 30, 60], target: [0, 10, 0] });
    if (time !== undefined) view.setTime(time);
  }, { from, time });
  await look('hill', 17.4);
  const before = await stillPicture(page);
  await look('street', 30);
  await settle(page);
  await look('street', 17.4);
  await settle(page);
  await look('hill');
  expect((await stillPicture(page)).equals(before)).toBe(true);
});

test('shaded corners leave the sea alone up to the horizon', async ({ page }) => {
  await load(page, 12);
  await page.evaluate(() => window.bench.view.setCamera({ mode: 'orbit', position: [80, 38, 110], target: [0, 12, 0] }));
  /** Brightness of the sky, the far shore and the open sea, down to where the quay begins. */
  const column = async (tier: number): Promise<number[]> => {
    await page.evaluate((tier) => window.bench.view.pinQuality(tier), tier);
    const picture = (await stillPicture(page)).toString('base64');
    return page.evaluate(async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      const { data: pixels } = context.getImageData(Math.round(image.width * 0.1), 0, 1, Math.round(image.height / 3));
      return Array.from({ length: pixels.length / 4 }, (_, y) => pixels[y * 4] + pixels[y * 4 + 1] + pixels[y * 4 + 2]);
    }, picture);
  };
  const [without, shaded] = [await column(1), await column(2)];
  expect(shaded.flatMap((light, y) => (light < 0.85 * without[y] ? [y] : []))).toEqual([]);
});

test('without motion nothing is drawn until something changes', async ({ page }) => {
  await load(page, 400);
  await stillPicture(page);
  const drawn = (act: string): Promise<number> => page.evaluate(async (name) => {
    const { view } = window.bench;
    const gl = document.querySelector<HTMLCanvasElement>('#city')!.getContext('webgl2')!;
    const { drawArraysInstanced, drawElementsInstanced } = WebGL2RenderingContext.prototype;
    let calls = 0;
    gl.drawArraysInstanced = (...args) => (calls++, drawArraysInstanced.apply(gl, args));
    gl.drawElementsInstanced = (...args) => (calls++, drawElementsInstanced.apply(gl, args));
    if (name === 'time') view.setTime(12.5);
    if (name === 'turn') view.turn(0.2);
    if (name === 'select') view.select(3);
    await new Promise((resolve) => setTimeout(resolve, 300));
    gl.drawArraysInstanced = drawArraysInstanced;
    gl.drawElementsInstanced = drawElementsInstanced;
    return calls;
  }, act);
  await expect.poll(() => drawn('nothing')).toBe(0);
  for (const act of ['time', 'turn', 'select']) {
    expect(await drawn(act), act).toBeGreaterThan(0);
  }
  await expect.poll(() => drawn('nothing')).toBe(0);
});

test('hover and click find the building under the cursor', async ({ page }) => {
  await load(page, 60);
  // Look straight down at one standing building; it must be the one that is found.
  const file = await page.evaluate(() => {
    const { view, city } = window.bench;
    const wanted = Array.from(city!.files.flags.keys()).find((f) => (city!.files.flags[f] & 1) !== 0)!;
    const seen: { hover: (number | null)[]; select: (number | null)[] } = { hover: [], select: [] };
    view.on('hover', ({ file }) => seen.hover.push(file));
    view.on('select', ({ file }) => seen.select.push(file));
    Object.assign(window, { seen });
    const { x, z } = view.placeOf(wanted)!;
    view.setCamera({ mode: 'orbit', position: [x, 260, z + 0.5], target: [x, 0, z] });
    return wanted;
  });
  await page.mouse.move(480, 300);
  await page.waitForFunction((f) => (window as unknown as { seen: { hover: number[] } }).seen.hover.at(-1) === f, file);
  await page.mouse.click(480, 300);
  await page.waitForFunction((f) => (window as unknown as { seen: { select: number[] } }).seen.select.at(-1) === f, file);

  // The page may slide the canvas aside without changing its size.
  await page.evaluate(() => (document.querySelector('canvas')!.style.transform = 'translateX(200px)'));
  const hoverAt = async (x: number): Promise<number | null | undefined> => {
    await page.evaluate(() => (window as unknown as { seen: { hover: unknown[] } }).seen.hover.push(-1));
    await page.mouse.move(x, 299);
    await page.mouse.move(x, 300);
    await page.waitForTimeout(250);
    return page.evaluate(() => (window as unknown as { seen: { hover: (number | null)[] } }).seen.hover.at(-1));
  };
  expect(await hoverAt(680)).toBe(file);
  expect(await hoverAt(480)).not.toBe(file);
});

// WebGL refuses a draw call whose sampler type does not match the bound texture, and says so on the console.
for (const tier of [0, 1, 2, 3, 4]) {
  test(`quality tier ${tier} draws every state without a GL error`, async ({ page }) => {
    const [skeleton, district] = ['skeleton', 'district'].map(fixture);
    await page.evaluate(async ({ skeleton, district, tier }) => {
      const { view, decodeCity, decodeDistrict, load } = window.bench;
      const bytes = (text: string): ArrayBuffer => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
      const frames = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));
      view.pinQuality(tier);
      await frames();
      await view.setCity(decodeCity(bytes(skeleton)));
      await frames();
      view.addDistrict(decodeDistrict(bytes(district)));
      await frames();
      const city = await load({ files: 150, snapshots: 20 });
      view.select(city.coupling.a[city.coupling.kind.indexOf(1)]);
      await frames();
      view.setMode('walk');
      await frames();
      view.clear();
      await frames();
      await load({ files: 40, snapshots: 20 });
      view.pinQuality((tier + 2) % 5);
      await frames();
      view.pinQuality(tier);
      await frames();
    }, { skeleton, district, tier });
  });
}

test('the overview returns to the first view from anywhere', async ({ page }) => {
  await load(page, 120);
  const views = await page.evaluate(() => {
    const { view } = window.bench;
    const first = view.getCamera();
    view.setMode('walk');
    view.overview();
    const fromStreet = view.getCamera();
    view.setCamera({ mode: 'orbit', position: [30, 40, 50], target: [0, 0, 0] });
    view.setFlyover(true);
    view.overview({ animate: true });
    return new Promise<unknown[]>((resolve) => setTimeout(() => resolve([first, fromStreet, view.getCamera()]), 1700));
  });
  expect(views[1]).toEqual(views[0]);
  expect(views[2]).toEqual(views[0]);
});

test('districts stream into a partial city and the finished one takes over', async ({ page }) => {
  const [skeleton, district, full] = ['skeleton', 'district', 'full'].map(fixture);
  const cameras = await page.evaluate(async (data) => {
    const { view, decodeCity, decodeDistrict } = window.bench;
    const bytes = (text: string): ArrayBuffer => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;
    await view.setCity(decodeCity(bytes(data.skeleton)));
    view.addDistrict(decodeDistrict(bytes(data.district)));
    view.setCamera({ mode: 'orbit', position: [40, 90, 160], target: [5, 0, 5] });
    const before = view.getCamera();
    await view.setCity(decodeCity(bytes(data.full)), { keepCamera: true });
    return [before, view.getCamera()];
  }, { skeleton, district, full });
  expect(cameras[1]).toEqual(cameras[0]);
});

test('a lost context comes back with the same picture', async ({ page }) => {
  await load(page, 300);
  await page.evaluate(() => window.bench.view.select(window.bench.city!.imports.src[0]));
  await settle(page);
  const before = await page.screenshot();
  const events = await page.evaluate(async () => {
    const gl = document.querySelector('canvas')!.getContext('webgl2')!;
    const extension = gl.getExtension('WEBGL_lose_context')!;
    const log: string[] = [];
    window.bench.view.on('contextlost', () => log.push('lost'));
    const usable = new Promise<void>((resolve) => window.bench.view.on('contextrestored', () => {
      log.push('restored');
      resolve();
    }));
    extension.loseContext();
    await new Promise((resolve) => setTimeout(resolve, 200));
    extension.restoreContext();
    await usable;
    return log;
  });
  expect(events).toEqual(['lost', 'restored']);
  await settle(page);
  expect((await page.screenshot()).equals(before)).toBe(true);
  // three.js announces both on the console.
  problems = problems.filter((text) => !/context lost|context restored/i.test(text));
});

test('districts raised before and during a lost context are all there after it', async ({ page }) => {
  const pictures: Buffer[] = [];
  for (const lose of [false, true]) {
    await page.evaluate(async (lose) => {
      const { view, load } = window.bench;
      const extension = document.querySelector('canvas')!.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
      const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 200));
      const city = await load({ files: 150, snapshots: 20 });
      const { offsets, ...columns } = city.time;
      /** The history of files `from` up to `to` only. */
      const slice = (from: number, to: number): typeof city.time => ({
        offsets: offsets.slice(from, to + 1).map((at) => at - offsets[from]),
        ...Object.fromEntries(Object.entries(columns).map(([name, column]) => [name, column.slice(offsets[from], offsets[to])])),
      }) as typeof city.time;
      const { firstFile, fileCount } = city.districts;
      const raise = (from: number, to: number): void => {
        for (let k = from; k < to; k++) view.addDistrict({ district: k, firstFile: firstFile[k], time: slice(firstFile[k], firstFile[k] + fileCount[k]) });
      };
      const half = firstFile.length >> 1;
      view.clear();
      await view.setCity({ ...city, partial: true, time: { ...slice(0, 0), offsets: new Uint32Array(city.fileCount + 1) } });
      raise(0, half);
      await pause();
      if (lose) extension.loseContext();
      raise(half, firstFile.length);
      await pause();
      if (!lose) return;
      const usable = new Promise<void>((resolve) => view.on('contextrestored', () => resolve()));
      extension.restoreContext();
      await usable;
    }, lose);
    await settle(page);
    pictures.push(await page.screenshot());
  }
  expect(pictures[1].equals(pictures[0])).toBe(true);
  problems = problems.filter((text) => !/context lost|context restored/i.test(text));
});

test('replacing and clearing cities leaves nothing on the GPU', async ({ page }) => {
  const counts: unknown[] = [];
  const cleared: unknown[] = [];
  for (let i = 0; i < 4; i++) {
    await load(page, 200);
    await page.evaluate(() => window.bench.view.select(window.bench.city!.imports.src[0]));
    await settle(page);
    counts.push(await memory(page));
    // Every other city replaces the one before it directly.
    if (i % 2 === 0) continue;
    await page.evaluate(() => window.bench.view.clear());
    await settle(page);
    cleared.push(await memory(page));
  }
  expect(new Set(counts.map((c) => JSON.stringify(c))).size).toBe(1);
  // What is left are the few targets every city shares.
  expect(cleared[1]).toEqual(cleared[0]);
  expect(await page.evaluate(() => {
    window.bench.view.dispose();
    return window.bench.view.memory();
  })).toEqual({ geometries: 0, textures: 0 });
});

test('walking stops at walls and the flyover ends on input', async ({ page }) => {
  await load(page, 200);
  const walked = await page.evaluate(async () => {
    const { view } = window.bench;
    view.setMode('walk');
    const start = view.getCamera().position;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }));
    const end = view.getCamera().position;
    return { moved: Math.hypot(end[0] - start[0], end[2] - start[2]), eye: end[1] };
  });
  expect(walked.moved).toBeGreaterThan(1);
  expect(walked.eye).toBeLessThan(2.2);
  const flights = await page.evaluate(async () => {
    const { view } = window.bench;
    const log: boolean[] = [];
    view.on('flyover', ({ playing }) => log.push(playing));
    view.setFlyover(true);
    await new Promise((resolve) => setTimeout(resolve, 200));
    document.querySelector('canvas')!.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, clientX: 300, clientY: 300, bubbles: true, cancelable: true }));
    return log;
  });
  expect(flights).toEqual([true, false]);
});

test('the picture follows the size of the canvas', async ({ page }) => {
  await load(page, 60);
  await page.setViewportSize({ width: 500, height: 700 });
  await settle(page);
  expect(await page.evaluate(() => {
    const canvas = document.querySelector('canvas')!;
    return canvas.width / canvas.height;
  })).toBeCloseTo(500 / 700, 2);
});
