import { busiest, linkAbove, repoLink } from './support/cityPage';
import { expect, test } from './support/test';

const FLASK = repoLink('pallets', 'flask');

test('the inspector shows the numbers of the file, at every date', async ({ city }) => {
  const facts = await city.open(FLASK);
  const count = facts.times.length;
  await city.expectSnapshot(count - 1);

  const [first, second] = busiest(facts, 2);
  await city.find(facts.paths[first]);
  for (const snapshot of [count - 1, Math.floor(count / 2), Math.floor(count / 5)]) {
    await city.goToSnapshot(snapshot, count);
    await city.expectDate(facts.times[snapshot]);
    // A file that is not there yet has no size, but keeps its history.
    const expected = facts.at(first, snapshot);
    const absent = expected.lines === null;
    await expect.poll(() => city.facts()).toEqual({ ...expected, ...(absent && { functions: null, complexity: null }) });
  }
  // The checks above would prove little if the numbers were the same at every date.
  expect(facts.at(first, count - 1)).not.toEqual(facts.at(first, Math.floor(count / 2)));

  await city.goToSnapshot(count - 1, count);
  await city.find(facts.paths[second]);
  expect(await city.facts()).toEqual(facts.at(second, count - 1));
});

test('clicking a building selects its file', async ({ page, city }) => {
  await city.open(FLASK);
  const { facts, file } = await city.opened();
  // The largest living files have plots wide enough to hit from above.
  const targets = facts.paths
    .map((_, f) => f)
    .filter((f) => facts.alive[f] && !facts.renamed[f])
    .sort((a, b) => facts.maxBytes[b] - facts.maxBytes[a])
    .slice(0, 2);
  for (const target of targets) {
    await page.goto(`/${linkAbove(file, target)}`);
    await city.expectScreen('exploring');
    await expect(city.inspector).toBeHidden();
    // Picking reads the frame that was drawn last, so the click is repeated until the new view is on screen.
    await expect(async () => {
      await city.canvas.click();
      await expect(city.fileName).toHaveAttribute('title', facts.paths[target], { timeout: 1000 });
    }).toPass();
    await city.expectSelected(facts.paths[target]);
  }
});

test('the camera orbits, walks and comes back', async ({ page, city }) => {
  await city.open(FLASK);
  await expect.poll(() => city.camera()?.mode).toBe('o');
  const overview = city.camera()!.numbers;

  const box = (await city.canvas.boundingBox())!;
  await page.mouse.move(box.width / 2, box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.width / 2 + 160, box.height / 2 + 30, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => city.camera()!.numbers.slice(0, 3)).not.toEqual(overview.slice(0, 3));

  const walk = page.getByRole('button', { name: 'Walk' });
  const orbit = page.getByRole('button', { name: 'Orbit' });
  await walk.click();
  await expect(walk).toHaveAttribute('aria-pressed', 'true');
  await expect(orbit).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => city.camera()?.mode).toBe('w');
  const [x, eye, z] = city.camera()!.numbers;
  expect(eye).toBeLessThan(3);
  await page.keyboard.down('w');
  await expect.poll(() => {
    const [toX, , toZ] = city.camera()!.numbers;
    return Math.hypot(toX - x, toZ - z);
  }).toBeGreaterThan(1);
  await page.keyboard.up('w');

  await page.keyboard.press('v');
  await expect(orbit).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => city.camera()?.mode).toBe('o');
});

test('everything can be done from the keyboard', async ({ page, city }) => {
  await page.goto('/');
  await city.expectScreen('landing');
  const link = page.getByRole('link', { name: /pallets\/\s*flask/ });
  await expect(link).toBeVisible();
  await city.repoInput.focus();
  await expect(async () => {
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused({ timeout: 100 });
  }).toPass();
  await page.keyboard.press('Enter');
  const { facts } = await city.opened();
  const count = facts.times.length;

  // Search: arrows move the choice, Enter takes it.
  await page.keyboard.press('/');
  await page.keyboard.type('sansio app.py');
  const chosen = page.getByRole('option', { selected: true });
  await expect(chosen).toContainText('app.py');
  const name = await chosen.innerText();
  if ((await page.getByRole('option').count()) > 1) {
    await page.keyboard.press('ArrowDown');
    await expect(chosen).not.toHaveText(name);
    await page.keyboard.press('ArrowUp');
  }
  await page.keyboard.press('Enter');
  await expect(city.search).toBeHidden();
  await expect(city.fileName).toHaveText('app.py');

  // Time.
  await page.keyboard.press(',');
  await city.expectSnapshot(count - 2);
  await page.keyboard.press('.');
  await city.expectSnapshot(count - 1);
  await city.timeline.focus();
  await page.keyboard.press('Home');
  await city.expectSnapshot(0);
  await city.expectDate(facts.times[0]);
  await page.keyboard.press('PageUp');
  await city.expectSnapshot(10);

  // Playback runs until it is stopped.
  await page.keyboard.press('Space');
  await expect.poll(async () => Number(await city.timeline.getAttribute('aria-valuenow'))).toBeGreaterThan(13);
  await page.keyboard.press('Space');
  const stopped = await city.timeline.getAttribute('aria-valuenow');
  await page.keyboard.press(',');
  await city.expectSnapshot(Number(stopped) - 2);

  // Panels open and close, and Escape undoes one thing at a time.
  const legend = page.getByRole('complementary', { name: 'Legend' });
  const open = await legend.isVisible();
  await page.keyboard.press('l');
  await expect(legend).toBeVisible({ visible: !open });
  if (open) await page.keyboard.press('l');
  await page.keyboard.press('Escape');
  await expect(legend).toBeHidden();
  await expect(city.inspector).toBeVisible();
  await page.keyboard.press('Shift+?');
  const help = page.getByRole('dialog').filter({ has: page.locator('kbd') });
  await expect(help).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  // The page learns that a dialog closed a moment after it is gone, too late for a key pressed by a robot.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(city.inspector).toBeHidden({ timeout: 500 });
  }).toPass();
});

test('the legend explains the picture and names the languages of the city', async ({ page, city }) => {
  await city.open(FLASK);
  const toggle = page.getByRole('button', { name: 'Legend', exact: true });
  const legend = page.getByRole('complementary', { name: 'Legend' });
  if (!(await legend.isVisible())) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(legend.getByRole('listitem').filter({ hasText: 'Python' })).toBeVisible();
  await toggle.click();
  await expect(legend).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});
