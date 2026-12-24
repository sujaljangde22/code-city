import type { Page } from '@playwright/test';
import type { CitySummary, Job } from '../../src/net/types';
import { busiest } from './support/cityPage';
import { forgetCity, isLocalStack } from './support/stack';
import { expect, test } from './support/test';

const OWNER = 'sujaljangde22';
const NAME = 'one-more-loop';

interface WireEvent { type: string; data: { stage?: string; progress?: number; kind?: string; city?: CitySummary; code?: string } }

/** Everything the server said about a job, from its first event on. */
async function eventsOf(page: Page, job: string): Promise<WireEvent[]> {
  const text = await (await page.request.get(`/api/jobs/${job}/events`)).text();
  return [...text.matchAll(/^event: (.+)\ndata: (.+)$/gm)].map(([, type, data]) => ({ type, data: JSON.parse(data) as WireEvent['data'] }));
}

const submitted = async (page: Page): Promise<Job> => {
  const response = await page.waitForResponse((r) => r.url().endsWith('/api/jobs') && r.request().method() === 'POST');
  expect(response.status()).toBe(202);
  return ((await response.json()) as { job: Job }).job;
};

declare global {
  interface Window { seen: { progress: number[]; raised: string[] } }
}

/** A small repo is analysed in two seconds, so what the page shows meanwhile is recorded instead of polled. */
const recordProgress = (page: Page): Promise<unknown> => page.addInitScript(() => {
  window.seen = { progress: [], raised: [] };
  const note = <T>(list: T[], value: T): void => {
    if (list.at(-1) !== value) list.push(value);
  };
  new MutationObserver(() => {
    if (document.body?.dataset.screen !== 'building') return;
    note(window.seen.progress, document.querySelector('progress')!.value);
    const raised = /(\d+) of (\d+)/.exec(document.querySelector('.build__districts')?.textContent ?? '');
    if (raised) note(window.seen.raised, raised[0]);
  }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
});

test('a repo is analysed live, and answered from the cache the next time', async ({ page, city, baseURL }) => {
  test.skip(!isLocalStack(baseURL!), 'needs the local compose stack, whose database it may change');
  forgetCity(baseURL!, OWNER, NAME);
  await recordProgress(page);
  await page.goto('/');
  await city.expectScreen('landing');

  await city.repoInput.fill(`https://github.com/${OWNER}/${NAME}`);
  const [first] = await Promise.all([submitted(page), city.buildButton.click()]);
  const { facts } = await city.opened(45_000);

  // What the visitor saw.
  const { progress, raised } = await page.evaluate(() => window.seen);
  expect(progress.length).toBeGreaterThan(3);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(raised.at(-1)).toBe(`${facts.districtCount} of ${facts.districtCount}`);

  // What the server really did.
  const live = await eventsOf(page, first.id);
  const stages = live.flatMap(({ data }) => data.stage ?? []);
  expect([...new Set(stages)]).toEqual(['queued', 'clone', 'history', 'sizes', 'parse', 'coupling', 'predict', 'encode']);
  expect(live.filter(({ type }) => type === 'chunk').map(({ data }) => data.kind)).toEqual([
    'skeleton',
    ...Array<string>(facts.districtCount).fill('district'),
  ]);
  const built = live.at(-1)!;
  expect(built.type).toBe('done');
  expect(built.data.city).toMatchObject({ sha: facts.head, files: facts.fileCount, commits: facts.commits });

  // The inspector and the server's file agree.
  const [file] = busiest(facts, 1);
  await city.find(facts.paths[file]);
  expect(await city.facts()).toEqual(facts.at(file, facts.times.length - 1));

  // Again: the same city, without the work.
  await page.goto('/');
  await city.expectScreen('landing');
  await city.repoInput.fill(`${OWNER}/${NAME}`);
  const [second] = await Promise.all([submitted(page), city.buildButton.click()]);
  expect((await city.opened()).facts.head).toBe(facts.head);
  const cached = await eventsOf(page, second.id);
  expect(cached.filter(({ type, data }) => type === 'chunk' || data.stage === 'parse')).toEqual([]);
  expect(cached.at(-1)!.data.city).toEqual(built.data.city);
});

test('addresses that are not GitHub repos are refused before anything is sent', async ({ page, city }) => {
  const sent: string[] = [];
  page.on('request', (request) => request.method() === 'POST' && sent.push(request.url()));
  await page.goto('/');
  await city.expectScreen('landing');
  const error = page.locator('#repo-error');
  const refuse = async (address: string, message: RegExp): Promise<void> => {
    await city.repoInput.fill(address);
    await expect(error).toBeEmpty();
    await city.repoInput.press('Enter');
    await expect(error).toHaveText(message);
    await expect(city.repoInput).toHaveAttribute('aria-invalid', 'true');
    await expect(city.repoInput).toBeFocused();
  };
  await refuse('not a repo', /owner\/repo/);
  await refuse('flask', /owner/);
  await refuse('https://gitlab.com/gitlab-org/gitlab', /gitlab\.com/);
  await refuse('https://github.com.example.org/pallets/flask', /github\.com\.example\.org/);
  await city.expectScreen('landing');
  expect(sent).toEqual([]);

  // The server does not rely on the page for this.
  for (const url of ['https://gitlab.com/gitlab-org/gitlab', 'https://github.com@example.org/a/b', 'file:///etc/passwd']) {
    const answer = await page.request.post('/api/jobs', { data: { url } });
    expect(answer.status(), url).toBe(400);
    expect(((await answer.json()) as { error: { code: string } }).error.code).toBe('invalid_url');
  }
});

test('a repo that does not exist is reported as such', async ({ page, city }) => {
  const missing = `${OWNER}/this-repo-does-not-exist`;
  await page.goto('/');
  await city.expectScreen('landing');
  await city.repoInput.fill(missing);
  const [job] = await Promise.all([submitted(page), city.buildButton.click()]);
  await city.expectScreen('failed', 45_000);
  const alert = page.getByRole('alert').filter({ has: page.getByRole('heading') });
  await expect(alert).toBeFocused();
  await expect(alert).toContainText(missing);
  await expect(alert.getByRole('link')).toHaveAttribute('href', `https://github.com/${missing}`);
  expect((await eventsOf(page, job.id)).at(-1)).toMatchObject({ type: 'failed', data: { code: 'not_found' } });

  await alert.getByRole('button').filter({ visible: true }).click();
  await city.expectScreen('landing');
});
