import { busiest, CityPage, repoLink } from './support/cityPage';
import { expect, test } from './support/test';

test('a copied link restores repo, commit, date, camera and selection for somebody else', async ({ page, city, context, browser, problems }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const facts = await city.open(repoLink('pallets', 'flask'));
  const count = facts.times.length;
  const snapshot = Math.floor(count * 0.7);
  const path = facts.paths[busiest(facts, 3)[2]];

  await city.goToSnapshot(snapshot, count);
  await city.find(path);
  const box = (await city.canvas.boundingBox())!;
  await page.mouse.move(box.width / 2, box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.width / 2 - 200, box.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  // The address bar follows once the camera has come to rest.
  await expect(async () => {
    const before = page.url();
    await page.keyboard.press('c');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 500 }).toBe(before);
  }).toPass();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const camera = city.camera()!;

  // A fresh context has no storage, cache or history in common with the first.
  const other = await browser.newContext({ baseURL: new URL(link).origin, viewport: page.viewportSize(), reducedMotion: 'reduce' });
  try {
    const visitor = await other.newPage();
    problems.watch(visitor);
    const there = new CityPage(visitor);
    await visitor.goto(link);
    const { facts: received } = await there.opened();
    expect(received.repo).toBe('pallets/flask');
    expect(received.head).toBe(facts.head);
    await expect(visitor.getByRole('heading', { level: 1 }).filter({ visible: true })).toHaveText('pallets/flask');
    await there.expectSnapshot(snapshot);
    await there.expectDate(facts.times[snapshot]);
    await there.expectSelected(path);
    expect(await there.facts()).toEqual(await city.facts());

    // Nudging the date makes the page write its own address again, camera included.
    await visitor.keyboard.press('.');
    await there.expectSnapshot(snapshot + 1);
    await expect.poll(() => visitor.url()).not.toBe(link);
    const restored = there.camera()!;
    expect(restored.mode).toBe(camera.mode);
    restored.numbers.forEach((value, i) => expect(value).toBeCloseTo(camera.numbers[i], 1));
  } finally {
    await other.close();
  }
});

test('a damaged or outdated link still leads somewhere sensible', async ({ page, city, problems }) => {
  await page.goto('/#7/pallets/flask');
  await city.expectScreen('landing');
  await expect(page.getByRole('status').filter({ visible: true, hasText: /link/i })).toBeVisible();

  // An unknown commit is looked up on the server, then the newest city of the repo opens instead.
  problems.expect(/^404 GET .*\/api\/cities\/pallets\/flask\/0{40}\.bin$/);
  await page.goto(`/${repoLink('pallets', 'flask', { sha: '0'.repeat(40) })}`);
  await city.expectScreen('exploring');
  await expect(page.getByRole('status').filter({ hasText: '0000000' })).toBeVisible();
});
