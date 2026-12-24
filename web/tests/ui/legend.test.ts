// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import type { App } from '../../src/app/app';
import { CityModel } from '../../src/app/model';
import { signal } from '../../src/app/signal';
import { createLegend } from '../../src/ui/legend';
import { testCity } from './city';

it('explains smoke only in a city that has predictions', () => {
  const city = testCity({ times: [0], files: [{ path: 'a.py' }] });
  const model = signal<CityModel | null>(new CityModel({ ...city, prediction: null }));
  const legend = createLegend({ model, screen: signal({ kind: 'exploring' }), panel: signal(null) } as unknown as App, () => false);
  const smoke = legend.querySelector<HTMLElement>('.legend__row--smoke')!;
  expect(smoke.hidden).toBe(true);
  model.value = new CityModel({ ...city, prediction: new Float32Array([1]) });
  expect(smoke.hidden).toBe(false);
});
