/** The page driven by run.ts and by hand: bench.html?files=5000 or bench.html?city=/path/to/city.bin */
import '../src/styles/fonts.css';
import { decodeCity, decodeDistrict } from '../src/data/decode';
import { CityView } from '../src/render/CityView';
import type { City } from '../src/types';
import { encodeCity } from './encode';
import { Meter } from './measure';
import { syntheticCity } from './synthetic';

const canvas = document.querySelector<HTMLCanvasElement>('#city')!;
const view = new CityView(canvas);

async function load(source: { files: number; snapshots?: number; seed?: number } | { url: string }): Promise<City> {
  const buffer = 'url' in source ? await fetch(source.url).then((r) => r.arrayBuffer()) : encodeCity(syntheticCity(source));
  const city = decodeCity(buffer);
  await view.setCity(city);
  view.setTime(city.snapshotCount - 1);
  return city;
}

const meter = new Meter(view, canvas);
const bench = {
  view,
  load,
  city: null as City | null,
  decodeCity,
  decodeDistrict,
  describeGpu: () => meter.describeGpu(),
  measureLoad: (source: Parameters<Meter['measureLoad']>[0]) => meter.measureLoad(source),
  measureFrames: (...args: Parameters<Meter['measureFrames']>) => meter.measureFrames(...args),
  measurePaced: (...args: Parameters<Meter['measurePaced']>) => meter.measurePaced(...args),
};
export type Bench = typeof bench;
Object.assign(window, { bench });

const query = new URLSearchParams(location.search);
const url = query.get('city');
const files = Number(query.get('files') ?? 0);
if (url) bench.city = await load({ url });
else if (files > 0) bench.city = await load({ files });
document.body.dataset.ready = 'true';
