import { expectAccessible } from './support/axe';
import { busiest, repoLink } from './support/cityPage';
import { expect, test } from './support/test';

const FLASK = repoLink('pallets', 'flask');

for (const [device, viewport] of Object.entries({ desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } })) {
  test.describe(device, () => {
    test.use({ viewport });

    test('start page and its messages', async ({ page, city }) => {
      await page.goto('/');
      await city.expectScreen('landing');
      await expect(page.getByRole('link').first()).toBeVisible();
      await expectAccessible(page, 'start page');
      await city.repoInput.fill('https://gitlab.com/a/b');
      await city.repoInput.press('Enter');
      await expect(page.locator('#repo-error')).not.toBeEmpty();
      await expectAccessible(page, 'start page with an error');
    });

    test('exploring, with every panel', async ({ page, city }) => {
      const facts = await city.open(FLASK);
      await expectAccessible(page, 'a city');
      for (const [key, panel] of [['l', 'aside.legend'], ['/', 'dialog[open]'], ['i', 'dialog[open]'], ['Shift+?', 'dialog[open]']] as const) {
        if (!(await page.locator(panel).isVisible())) await page.keyboard.press(key);
        await expect(page.locator(panel)).toBeVisible();
        await expectAccessible(page, `panel opened with ${key}`);
        await page.keyboard.press('Escape');
        await expect(page.locator(panel)).toBeHidden();
      }
      await city.find(facts.paths[busiest(facts, 1)[0]]);
      await expectAccessible(page, 'a selected file');
    });
  });
}

test('building and failing', async ({ page, city, problems }) => {
  // The real job is over too soon to be looked at, so this one screen gets a job that never moves.
  const job = { id: 'waiting', repo: { owner: 'pallets', name: 'click' }, state: 'running', stage: 'parse', progress: 0.5, attempt: 1, error: null, city: null };
  problems.expect(/^503 GET .*\/api\/jobs\/waiting/);
  await page.route('**/api/jobs', (route) => route.fulfill({ status: 202, json: { job } }));
  await page.route('**/api/jobs/waiting**', (route) => (route.request().url().endsWith('/events') ? route.abort('connectionrefused') : route.fulfill({ json: { job } })));
  problems.expect(/ERR_CONNECTION_REFUSED .*\/api\/jobs\/waiting\/events/);
  await page.goto('/');
  await city.expectScreen('landing');
  await city.repoInput.fill('pallets/click');
  await city.buildButton.click();
  await city.expectScreen('building');
  await expectAccessible(page, 'building');

  await page.unroute('**/api/jobs');
  await page.route('**/api/jobs', (route) => route.fulfill({ status: 429, headers: { 'Retry-After': '120' }, json: { error: { code: 'rate_limited', message: 'Too many.' } } }));
  problems.expect(/^429 POST .*\/api\/jobs$/);
  await page.goto('/');
  await city.expectScreen('landing');
  await city.repoInput.fill('pallets/click');
  await city.buildButton.click();
  await city.expectScreen('failed');
  await expectAccessible(page, 'failed');
});
