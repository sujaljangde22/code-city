import { gunzipSync } from 'node:zlib';
import { expect, type Locator, type Page } from '@playwright/test';
import { decodeCity } from '../../../src/data/decode';
import { layoutCity } from '../../../src/layout/treemap';
import { decodeShare, encodeShare, type ShareState } from '../../../src/app/share';
import { readCity, type CityFacts, type FileFacts } from './ccty';

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A finished city as the page received it, and what a second reader finds in it. */
export interface Download { url: string; file: Buffer; facts: CityFacts }

/** The static build stores its cities compressed. */
const unpack = (file: Buffer): Buffer => (file[0] === 0x1f && file[1] === 0x8b ? gunzipSync(file) : file);

/** The page as a visitor meets it. The only place that knows how to find things on it. */
export class CityPage {
  readonly timeline: Locator;
  readonly inspector: Locator;
  readonly fileName: Locator;
  readonly canvas: Locator;
  readonly search: Locator;
  readonly repoInput: Locator;
  readonly buildButton: Locator;
  readonly #downloads: { url: string; body: Promise<Buffer> }[] = [];

  constructor(readonly page: Page) {
    this.timeline = page.getByRole('slider');
    this.inspector = page.locator('aside[aria-labelledby="inspector-title"]');
    this.fileName = page.locator('#inspector-title');
    this.canvas = page.locator('#city');
    this.search = page.getByRole('combobox');
    this.repoInput = page.locator('#repo');
    this.buildButton = page.locator('form button[type="submit"]');
    page.on('response', (response) => {
      if (!/\.bin(\?|$)/.test(response.url()) || !response.ok()) return;
      const body = response.body();
      // Only asked for if the test needs it; the page may have moved on before it was complete.
      body.catch(() => undefined);
      this.#downloads.push({ url: response.url(), body });
    });
  }

  async expectScreen(kind: 'landing' | 'opening' | 'building' | 'exploring' | 'failed', timeout = 15_000): Promise<void> {
    await expect(this.page.locator('body')).toHaveAttribute('data-screen', kind, { timeout });
  }

  /** Follows a link and returns the city it opened. */
  async open(hash: string): Promise<CityFacts> {
    await this.page.goto(`/${hash}`);
    return (await this.opened()).facts;
  }

  /** Waits for a city to be open and returns the file the page is showing. */
  async opened(timeout?: number): Promise<Download> {
    await this.expectScreen('exploring', timeout);
    const repo = await this.page.locator('h1').filter({ visible: true }).innerText();
    // The start page may have loaded it already, as its backdrop.
    for (const { url, body } of this.#downloads.toReversed()) {
      const file = unpack(await body);
      const facts = readCity(file);
      if (facts.repo === repo) return { url, file, facts };
    }
    throw new Error(`the page shows ${repo} without having downloaded it`);
  }

  async find(path: string): Promise<void> {
    await this.page.keyboard.press('/');
    await expect(this.search).toBeFocused();
    await this.search.fill(path);
    await this.search.press('Enter');
    await this.expectSelected(path);
  }

  async expectSelected(path: string): Promise<void> {
    await expect(this.inspector).toBeVisible();
    await expect(this.fileName).toHaveAttribute('title', path);
    await expect(this.fileName).toHaveText(path.slice(path.lastIndexOf('/') + 1));
  }

  /** Selects by a click on what the camera circles. It is shown in the middle of what the panel at the right leaves free. */
  async clickMiddle(): Promise<void> {
    const box = (await this.canvas.boundingBox())!;
    const side = await this.page.locator('.side').filter({ visible: true }).boundingBox({ timeout: 100 }).catch(() => null);
    await this.canvas.click({ position: { x: (side && side.width < box.width / 2 ? side.x : box.width) / 2, y: box.height / 2 } });
  }

  /** The numbers in the inspector, those behind "More numbers" included. Dashes, for "does not apply", read as null. */
  async facts(): Promise<Record<keyof FileFacts, number | null>> {
    const more = this.inspector.locator('.more--facts');
    if (await more.isVisible() && (await more.getAttribute('open')) === null) await more.locator('summary').click();
    const read = async (key: string): Promise<number | null> => {
      const text = await this.inspector.locator(`.fact--${key} dd`).innerText();
      return /\d/.test(text) ? Number(text.replace(/\D/g, '')) : null;
    };
    const [lines, functions, complexity, commits, churn, fixes] = await Promise.all(
      ['lines', 'functions', 'complexity', 'commits', 'churn', 'fixes'].map(read),
    );
    return { lines, functions, complexity, commits, churn, fixes };
  }

  /** Presses the timeline where a snapshot is drawn. */
  async goToSnapshot(snapshot: number, count: number): Promise<void> {
    const box = (await this.timeline.boundingBox())!;
    await this.timeline.click({ position: { x: ((snapshot + 0.5) / count) * box.width, y: box.height / 2 } });
    await this.expectSnapshot(snapshot);
  }

  async expectSnapshot(snapshot: number): Promise<void> {
    await expect(this.timeline).toHaveAttribute('aria-valuenow', String(snapshot + 1));
  }

  async expectDate(unixSeconds: number): Promise<void> {
    await expect(this.timeline).toHaveAttribute('aria-valuetext', new RegExp(`\\b${day.format(unixSeconds * 1000)}\\b`));
  }

  /** The camera as the address bar tells it: mode, then position and target. */
  camera(): { mode: string; numbers: number[] } | null {
    const [mode, ...numbers] = (/[?&]c=([^&]+)/.exec(new URL(this.page.url()).hash)?.[1] ?? '').split(',');
    return mode === '' ? null : { mode, numbers: numbers.map(Number) };
  }
}

/** A link to a repo that asks only for what is given. */
export function repoLink(owner: string, name: string, asks: Partial<ShareState> = {}): string {
  const plain = decodeShare(`#1/${owner}/${name}`);
  if (!plain.ok) throw new Error(`${owner}/${name} is not a repo`);
  return encodeShare({ ...plain.state, ...asks });
}

/** A link that looks straight down on one building, which then stands in the middle of the picture. */
export function linkAbove(file: Buffer, building: number): string {
  const city = decodeCity(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
  const [x, z] = layoutCity(city).buildings.subarray(building * 4);
  const { owner, name, head } = city.meta.repo;
  return repoLink(owner, name, { sha: head, camera: { mode: 'orbit', position: [x, 260, z + 0.5], target: [x, 0, z] } });
}

/** Living source files, those with most commits first. */
export function busiest(city: CityFacts, count: number): number[] {
  const last = city.times.length - 1;
  return city.paths
    .map((_, file) => ({ file, commits: city.at(file, last).commits }))
    .filter(({ file }) => city.alive[file] && city.parsed[file] && !city.renamed[file])
    .sort((a, b) => b.commits - a.commits || a.file - b.file)
    .slice(0, count)
    .map(({ file }) => file);
}
