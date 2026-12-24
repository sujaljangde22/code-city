import { busiest } from './support/cityPage';
import { serveStatic } from './support/staticSite';
import { expect, test } from './support/test';

// E2E_STATIC_URL points the test at a static build that is already being served, to try a host's configuration.
const given = process.env.E2E_STATIC_URL;
const sites = given
  ? [{ name: given, forStaticHost: true, unknown: '404' as const }]
  : [
      { name: 'the static build', forStaticHost: true, unknown: '404' as const },
      { name: 'the normal build, on a host that answers 404', forStaticHost: false, unknown: '404' as const },
      { name: 'the normal build, on a host that answers with the start page', forStaticHost: false, unknown: 'start page' as const },
    ];

for (const { name, ...kind } of sites) {
  test.describe(`without a server: ${name}`, () => {
    let site: Awaited<ReturnType<typeof serveStatic>>;
    test.beforeAll(async ({}, { parallelIndex }) => {
      site = given ? { origin: given, close: async () => undefined } : await serveStatic(kind, parallelIndex);
    });
    test.afterAll(() => site.close());

    test('preloaded cities can be explored, and the page says that new ones cannot be built', async ({ page, city, problems }) => {
      const asked: string[] = [];
      page.on('request', (request) => {
        if (new URL(request.url()).pathname.startsWith('/api/')) asked.push(request.url());
      });
      if (!kind.forStaticHost) problems.expect(/^40[45] (GET|POST) .*\/api\//);
      await page.goto(site.origin);
      await city.expectScreen('landing');
      const notice = page.getByText(/cannot be analysed/i).filter({ visible: true });
      await expect(notice).toBeVisible();

      await city.repoInput.fill('sindresorhus/is');
      await city.buildButton.click();
      await expect(page.locator('#repo-error')).toContainText('sindresorhus/is');
      await city.expectScreen('landing');

      // A stored repo opens from the input too.
      await city.repoInput.fill('https://github.com/pallets/flask');
      await city.buildButton.click();
      const { facts } = await city.opened();
      const [file] = busiest(facts, 1);
      await city.find(facts.paths[file]);
      expect(await city.facts()).toEqual(facts.at(file, facts.times.length - 1));

      // Links survive a reload.
      await expect.poll(() => city.camera()).not.toBeNull();
      await page.reload();
      await city.expectScreen('exploring');
      await city.expectSelected(facts.paths[file]);
      if (kind.forStaticHost) expect(asked, 'requests to an API that does not exist').toEqual([]);
    });
  });
}
