import { test as base, type Page } from '@playwright/test';
import { CityPage } from './cityPage';

export { expect } from '@playwright/test';

/** Without a graphics card the driver remarks on its own speed. With one, such a remark would be news. */
const software = Boolean(process.env.CI || process.env.E2E_SOFTWARE_GL);

/** Everything the browser complains about. A test fails if anything is left at its end. */
export class Problems {
  readonly #seen: string[] = [];
  readonly #expected: RegExp[] = [];

  watch(page: Page): void {
    page.on('console', (message) => {
      // Chrome reports every failed request here too, without its address; those are caught below.
      const isRequest = message.text().startsWith('Failed to load resource');
      const isAboutSpeed = software && /GL Driver Message \(OpenGL, Performance|KHR_parallel_shader_compile extension not supported/.test(message.text());
      if (['error', 'warning'].includes(message.type()) && !isRequest && !isAboutSpeed) this.#seen.push(`console: ${message.text()}`);
    });
    page.on('pageerror', (error) => this.#seen.push(`exception: ${error.message}`));
    page.on('response', (response) => {
      if (response.status() >= 400) this.#seen.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    });
    page.on('requestfailed', (request) => {
      // Closing an event stream or leaving a page is reported as an aborted request.
      if (request.failure()?.errorText !== 'net::ERR_ABORTED') this.#seen.push(`${request.failure()?.errorText} ${request.url()}`);
    });
  }

  /** Announces a problem that belongs to the test. */
  expect(pattern: RegExp): void {
    this.#expected.push(pattern);
  }

  unexpected(): string[] {
    return this.#seen.filter((problem) => !this.#expected.some((pattern) => pattern.test(problem)));
  }
}

export const test = base.extend<{ problems: Problems; city: CityPage }>({
  problems: [
    async ({ page }, use) => {
      const problems = new Problems();
      problems.watch(page);
      await use(problems);
      base.expect(problems.unexpected(), 'errors and failed requests in the browser').toEqual([]);
    },
    { auto: true },
  ],
  city: async ({ page }, use) => use(new CityPage(page)),
});
