import type { CitySummary } from '../../src/net/types';
import { repoLink } from './support/cityPage';
import { PRELOADED } from './support/stack';
import { expect, test } from './support/test';

test('the start page lists the preloaded cities and leads into them', async ({ page, city }) => {
  await page.goto('/');
  await city.expectScreen('landing');
  const list = page.getByRole('navigation');
  for (const { name } of PRELOADED) await expect(list.getByRole('link').filter({ hasText: name })).toBeVisible();
  await list.getByRole('link').filter({ hasText: 'express' }).click();
  expect((await city.opened()).facts.repo).toBe('expressjs/express');
  await expect(page).toHaveTitle(/expressjs\/express/);
});

for (const { owner, name } of PRELOADED) {
  test(`${owner}/${name} opens from the files that ship with the site`, async ({ page, city }) => {
    const { cities } = (await (await page.request.get('/cities/index.json')).json()) as { cities: CitySummary[] };
    const listed = cities.find((c) => c.owner === owner && c.name === name)!;
    await page.goto(`/${repoLink(owner, name, { sha: listed.sha })}`);
    const { facts, file, url } = await city.opened();

    expect(new URL(url).pathname).toBe(listed.url);
    expect(file.byteLength).toBe(listed.bytes);
    expect({ sha: facts.head, files: facts.fileCount, commits: facts.commits }).toEqual({ sha: listed.sha, files: listed.files, commits: listed.commits });
    await city.expectDate(facts.times.at(-1)!);
    await expect(page.getByRole('heading', { level: 1 }).filter({ visible: true })).toHaveText(`${owner}/${name}`);
  });
}
