/** Everything heavy about a new city, off the main thread: layout, the state table, fires, lamps and routes. */
import { layoutCity, type CityLayout, type LayoutInput } from '../layout/treemap';
import { ledgesOf, placeLamps } from '../layout/furniture';
import { StreetMap, type RouteRequest, type Streets } from '../layout/streets';
import type { City, DistrictChunk } from '../types';
import { districtTops, expandState, findFires, findSmokes, stateShape, type Fires, type Smokes, type StateShape } from './state';

export type BuildInput = LayoutInput & Pick<City, 'snapshots' | 'snapshotCount' | 'time' | 'heat' | 'prediction' | 'partial'>;

export interface BuiltCity {
  layout: CityLayout;
  shape: StateShape;
  /** One texel per file and snapshot, already padded to the texture's size. */
  table: Uint32Array;
  ledges: Float32Array;
  lamps: Float32Array;
  /** Tallest building per district and snapshot, in metres: districtTops[k * snapshots + s]. */
  districtTops: Float32Array;
  fires: Fires;
  smokes: Smokes;
  timings: { layoutMs: number; expandMs: number };
}

export interface BuiltDistrict { firstFile: number; rows: number; table: Uint32Array; ledges: Float32Array; tops: Float32Array }

export type Request =
  | { type: 'build'; city: BuildInput }
  | { type: 'district'; chunk: DistrictChunk }
  | { type: 'routes'; routes: RouteRequest };
export type Result = BuiltCity | BuiltDistrict | Streets;

export class CityBuilder {
  private times: Uint32Array = new Uint32Array(0);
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
    const t1 = performance.now();
    const shape = stateShape(city.fileCount, city.snapshotCount);
    const table = new Uint32Array(shape.width * shape.height);
    expandState(table, city.time, city.partial ? null : city.heat, city.snapshots.time);
    const fires = findFires(city, table);
    const smokes = findSmokes(city);
    const ledges = ledgesOf(city.time);
    this.times = city.snapshots.time;
    this.layout = layout;
    this.map = null;
    const tops = districtTops(table, city.files.district, city.districts.dir.length, city.snapshotCount);
    return { layout, shape, table, ledges, lamps, districtTops: tops, fires, smokes, timings: { layoutMs: t1 - t0, expandMs: performance.now() - t1 } };
  }

  private district({ firstFile, time }: DistrictChunk): BuiltDistrict {
    const S = this.times.length;
    const rows = time.offsets.length - 1;
    for (const snap of time.snap) if (snap >= S) throw new Error('district chunk does not belong to this city');
    const table = new Uint32Array(rows * S);
    expandState(table, time, null, this.times);
    const tops = districtTops(table, new Uint16Array(rows), 1, S);
    return { firstFile, rows, table, ledges: ledgesOf(time, firstFile), tops };
  }

  private routes(request: RouteRequest): Streets {
    if (!this.layout) throw new Error('no city');
    this.map ??= new StreetMap(this.layout);
    return this.map.route(request);
  }
}
