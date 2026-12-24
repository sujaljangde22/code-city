import type { Page } from '@playwright/test';
import { busiest, linkAbove, repoLink } from './support/cityPage';
import { expect, test } from './support/test';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

/** Nothing may stick out sideways, and nothing that can be pressed may lie outside the screen. */
async function expectFits(page: Page): Promise<void> {
  const outside = await page.evaluate(() => {
    const wide = document.documentElement.scrollWidth > window.innerWidth ? [`page is ${document.documentElement.scrollWidth}px wide`] : [];
    const lost = [...document.querySelectorAll('button, a, input, [role="slider"]')]
      .filter((element) => element.checkVisibility({ visibilityProperty: true }))
      .map((element) => ({ element, box: element.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.left < -1 || box.right > window.innerWidth + 1))
      .map(({ element }) => element.outerHTML.slice(0, 120));
    return [...wide, ...lost];
  });
  expect(outside).toEqual([]);
}

test('the whole visit works by touch on a small screen', async ({ page, city }) => {
  await page.goto('/');
  await city.expectScreen('landing');
  await expect(page.getByRole('link').first()).toBeVisible();
  await expectFits(page);

  await page.getByRole('link').filter({ hasText: 'flask' }).tap();
  const { facts, file } = await city.opened();
  await expectFits(page);
  await expect(page.getByRole('button', { name: 'Walk' })).toBeHidden();

  // The tools that do not fit are behind one button.
  const more = page.locator('.toolbar__more');
  await more.tap();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expectFits(page);
  await more.tap();

  await page.getByRole('button', { name: 'Find a file' }).tap();
  const path = facts.paths[busiest(facts, 1)[0]];
  await city.search.fill(path);
  await page.getByRole('option').first().tap();
  await city.expectSelected(path);
  await expectFits(page);
  expect(await city.facts()).toEqual(facts.at(facts.paths.indexOf(path), facts.times.length - 1));

  const box = (await city.timeline.boundingBox())!;
  await page.touchscreen.tap(box.x + box.width * 0.25, box.y + box.height / 2);
  await expect.poll(async () => Number(await city.timeline.getAttribute('aria-valuenow'))).toBeLessThan(facts.times.length / 2);

  // Tapping a building selects it.
  const largest = facts.maxBytes.indexOf(Math.max(...facts.maxBytes.filter((_, f) => facts.alive[f] && !facts.renamed[f])));
  await page.goto(`/${linkAbove(file, largest)}`);
  await city.expectScreen('exploring');
  await expect(city.inspector).toBeHidden();
  await expect(async () => {
    await city.canvas.tap();
    await expect(city.fileName).toHaveAttribute('title', facts.paths[largest], { timeout: 1000 });
  }).toPass();
});

test('a link opens with its selection', async ({ city }) => {
  const facts = await city.open(repoLink('pallets', 'flask', { file: 'src/flask/app.py' }));
  await city.expectSelected('src/flask/app.py');
  expect(facts.paths).toContain('src/flask/app.py');
});
