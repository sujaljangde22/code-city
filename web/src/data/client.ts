import type { City, DistrictChunk } from '../types';
import type { RouteRequest, Streets } from '../layout/streets';
import type { BuiltCity, BuiltDistrict, Request, Result } from './cityWorker';

interface Reply { id: number; result?: Result; error?: string }

/** Promise-based front of the city worker. Requests are answered in order. */
export class CityWorker {
  private readonly worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'city' });
  private readonly waiting = new Map<number, { resolve: (r: Result) => void; reject: (e: Error) => void }>();
  private next = 0;

  constructor() {
    this.worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      const entry = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if (data.result) entry?.resolve(data.result);
      else entry?.reject(new Error(data.error ?? 'city worker failed'));
    };
    this.worker.onerror = (event) => {
      for (const { reject } of this.waiting.values()) reject(new Error(event.message || 'city worker failed to load'));
      this.waiting.clear();
    };
  }

  build(city: City): Promise<BuiltCity> {
    // Only what the worker needs: cloning the strings of a large city is slow.
    const { dirs, districts, files, fileCount, snapshots, snapshotCount, time, heat, prediction, partial } = city;
    return this.ask({ type: 'build', city: { dirs, districts, files, fileCount, snapshots, snapshotCount, time, heat, prediction, partial } });
  }

  district(chunk: DistrictChunk): Promise<BuiltDistrict> {
    return this.ask({ type: 'district', chunk });
  }

  routes(routes: RouteRequest): Promise<Streets> {
    return this.ask({ type: 'routes', routes });
  }

  /** Answers still due will never arrive. */
  dispose(): void {
    this.worker.terminate();
    this.waiting.clear();
  }

  private ask<T extends Result>(request: Request): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (r: Result) => void, reject });
      this.worker.postMessage({ id, request });
    });
  }
}
