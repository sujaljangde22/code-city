/** Everything heavy about a new city, off the main thread: layout, the state table, fires, what stands in the streets, and routes. */
import { layoutCity, type CityLayout, type LayoutInput } from '../layout/treemap';
import { formsOf } from '../layout/forms';
import { placeLamps } from '../layout/furniture';
import { placeCars, placeTrees } from '../layout/life';
import { StreetMap, type RouteRequest, type Streets } from '../layout/streets';
import type { City, DistrictChunk } from '../types';
import { districtTops, expandState, findFires, findSmokes, peaksOf, stateShape, type Smokes, type StateShape } from './state';

export type BuildInput = LayoutInput & Pick<City, 'snapshots' | 'snapshotCount' | 'time' | 'heat' | 'prediction' | 'partial'>;

export interface BuiltCity {
  layout: CityLayout;
  shape: StateShape;
  /** One texel per file and snapshot, already padded to the texture's size. */
  table: Uint32Array;
  /** The shape of each file's building, see layout/forms.ts. */
  forms: Uint8Array;
  lamps: Float32Array;
  trees: Float32Array;
  cars: Float32Array;
  /** Tallest building around the middle of each district, where its sign hangs, in metres: districtTops[k * snapshots + s]. */
  districtTops: Float32Array;
  /** The tallest each file ever is, in metres; 0 while its district has not arrived. */
  peaks: Float32Array;
  /** Files that burn at some time. When, and how fiercely, is in the table. */
  fires: Uint32Array;
  smokes: Smokes;
  timings: { layoutMs: number; expandMs: number };
}

export interface BuiltDistrict {
  firstFile: number;
  rows: number;
  table: Uint32Array;
  peaks: Float32Array;
  forms: Uint8Array;
  tops: Float32Array;
}

/** Whether a building stands so close to the middle of its district that a sign there has to clear it. */
function nearMiddle({ buildings, districts }: CityLayout, file: number, district: number): boolean {
  const reach = (axis: 0 | 1): number => Math.abs(buildings[file * 4 + axis] - districts[district * 4 + axis]) - buildings[file * 4 + 2 + axis];
  return reach(0) < SIGN_CLEARS && reach(1) < SIGN_CLEARS;
}
const SIGN_CLEARS = 14; // metres

export type Request =
  | { type: 'build'; city: BuildInput }
  | { type: 'district'; chunk: DistrictChunk }
  | { type: 'routes'; routes: RouteRequest };
export type Result = BuiltCity | BuiltDistrict | Streets;

export class CityBuilder {
  private times: Uint32Array = new Uint32Array(0);
  private files: LayoutInput['files'] | null = null;
  private layout: CityLayout | null = null;
  private map: StreetMap | null = null;

  handle(request: Request): Result {
    switch (request.type) {
      case 'build': return this.build(request.city);
      case 'district': return this.district(request.chunk);
      case 'routes': return this.routes(request.routes);
    }
  }

  private build(city: BuildInput): BuiltCity {
    const t0 = performance.now();
    const layout = layoutCity(city);
    const lamps = placeLamps(layout);
    const trees = placeTrees(layout);
    const cars = placeCars(layout);
    const t1 = performance.now();
    const shape = stateShape(city.fileCount, city.snapshotCount);
    const table = new Uint32Array(shape.width * shape.height);
    expandState(table, city.time, city.partial ? null : city.heat, city.snapshots.time);
    const fires = findFires(city, table);
    const smokes = findSmokes(city);
    const peaks = peaksOf(table, city.fileCount, city.snapshotCount);
    const forms = formsOf(peaks, layout.buildings, city.files);
    this.times = city.snapshots.time;
    this.files = city.files;
    this.layout = layout;
    this.map = null;
    const tops = districtTops(table, city.files.district, city.districts.dir.length, city.snapshotCount, (file) => nearMiddle(layout, file, city.files.district[file]));
    return { layout, shape, table, forms, lamps, trees, cars, districtTops: tops, peaks, fires, smokes, timings: { layoutMs: t1 - t0, expandMs: performance.now() - t1 } };
  }

  private district({ district, firstFile, time }: DistrictChunk): BuiltDistrict {
    const { layout, files } = this;
    if (!layout || !files) throw new Error('no city');
    const S = this.times.length;
    const rows = time.offsets.length - 1;
    for (const snap of time.snap) if (snap >= S) throw new Error('district chunk does not belong to this city');
    const table = new Uint32Array(rows * S);
    expandState(table, time, null, this.times);
    const tops = districtTops(table, new Uint16Array(rows), 1, S, (row) => nearMiddle(layout, firstFile + row, district));
    const peaks = peaksOf(table, rows, S);
    return { firstFile, rows, table, peaks, forms: formsOf(peaks, layout.buildings, files, firstFile), tops };
  }

  private routes(request: RouteRequest): Streets {
    if (!this.layout) throw new Error('no city');
    this.map ??= new StreetMap(this.layout);
    return this.map.route(request);
  }
}
