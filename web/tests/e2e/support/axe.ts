import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** Every rule axe has, contrast and good practice included. */
export async function expectAccessible(page: Page, screen: string): Promise<void> {
  // Colours are judged as they are, so nothing may be fading.
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length)).toBe(0);
  const { violations, incomplete } = await new AxeBuilder({ page }).analyze();
  const found = violations.flatMap(({ id, help, nodes }) =>
    nodes.map(({ target, failureSummary }) => `${id}: ${help}\n  ${target.join(' ')}\n  ${failureSummary?.split('\n').at(1)?.trim()}`),
  );
  const undecided = incomplete.filter(({ id }) => id === 'color-contrast').flatMap(({ nodes }) => nodes.map(({ target }) => target.join(' ')));
  expect.soft([...found, ...(await lowContrast(page, undecided))], `accessibility of: ${screen}`).toEqual([]);
}

/**
 * Axe gives no verdict on text that stands on a gradient or on the city itself. For those, the picture behind the
 * text is looked at: the text is made invisible with its underline, and its colour is compared with the brightest and
 * the darkest parts of what is left, single sparks aside. Only what lies inside the padding counts, because no letter
 * can stand where a round corner shows the city. An empty field is judged by its placeholder.
 */
async function lowContrast(page: Page, selectors: string[]): Promise<string[]> {
  if (selectors.length === 0) return [];
  const texts = await page.evaluate((list) => list.flatMap((selector) => {
    const element = document.querySelector<HTMLElement>(selector);
    const box = element?.getBoundingClientRect();
    if (!element || !box) return [];
    // Text that is scrolled out of its panel has the same colours as the text beside it, which was judged.
    if (!element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))) return [];
    const empty = element instanceof HTMLInputElement && element.value === '';
    const style = getComputedStyle(element, empty ? '::placeholder' : null);
    const size = Number.parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    const { paddingTop, paddingRight, paddingBottom, paddingLeft } = getComputedStyle(element);
    const [top, right, bottom, left] = [paddingTop, paddingRight, paddingBottom, paddingLeft].map(Number.parseFloat);
    return [{
      selector, color: style.color, wanted: large ? 3 : 4.5,
      // Whole pixels only: one on the edge shows some of what lies outside.
      x0: Math.ceil(box.left + left), y0: Math.ceil(box.top + top), x1: Math.floor(box.right - right), y1: Math.floor(box.bottom - bottom),
    }];
  }), selectors);

  const hide = texts.map(({ selector }) => `${selector}, ${selector}::placeholder { color: transparent !important; text-decoration-color: transparent !important }`);
  await page.evaluate((rules) => {
    const sheet = new CSSStyleSheet();
    rules.forEach((rule) => sheet.insertRule(rule));
    document.adoptedStyleSheets.push(sheet);
  }, hide);
  const picture = (await page.screenshot({ scale: 'css' })).toString('base64');
  await page.evaluate(() => void document.adoptedStyleSheets.pop());

  return page.evaluate(async ({ texts, picture }) => {
    const bytes = Uint8Array.from(atob(picture), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })!;
    const luminance = (rgb: ArrayLike<number>): number => {
      const [r, g, b] = [0, 1, 2].map((i) => (rgb[i] <= 10.3 ? rgb[i] / 3294.6 : ((rgb[i] / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    return texts.flatMap(({ selector, color, wanted, x0, y0, x1, y1 }) => {
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
      const behind = Array.from({ length: data.length / 4 }, (_, i) => luminance(data.subarray(i * 4))).sort((a, b) => a - b);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const ink = luminance(context.getImageData(0, 0, 1, 1).data);
      const worst = Math.min(...[0.02, 0.98].map((share) => ratio(ink, behind[Math.floor(share * (behind.length - 1))])));
      return worst < wanted ? [`color-contrast, measured: ${worst.toFixed(2)} where ${wanted} is needed\n  ${selector}`] : [];
    });
  }, { texts, picture });
}
