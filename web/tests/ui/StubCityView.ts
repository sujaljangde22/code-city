import type { CameraMode, CameraState, City, CityViewEvents, DistrictChunk, ICityView } from '../../src/types';

type Listeners = { [K in keyof CityViewEvents]: Set<(e: CityViewEvents[K]) => void> };

/** Stands in for the 3D view: keeps the state the page can observe and records what was asked of it. */
export class StubCityView implements ICityView {
  readonly calls: string[] = [];
  software = false;
  glass = true;
  city: City | null = null;
  time = 0;
  covered = { left: 0, right: 0 };
  selected: number | null = null;
  camera: CameraState = { mode: 'orbit', position: [120, 90, 120], target: [0, 0, 0] };
  readonly #listeners: Listeners = {
    hover: new Set(), select: new Set(), mode: new Set(), camera: new Set(), flyover: new Set(), glass: new Set(), contextlost: new Set(),
    contextrestored: new Set(),
  };

  emit<K extends keyof CityViewEvents>(event: K, payload: CityViewEvents[K]): void {
    for (const listener of this.#listeners[event]) listener(payload);
  }

  setCity(city: City, options: { keepCamera?: boolean } = {}): Promise<void> {
    this.calls.push(`setCity ${city.partial ? 'partial' : 'full'}${options.keepCamera ? ' keepCamera' : ''}`);
    this.city = city;
    return Promise.resolve();
  }

  addDistrict(chunk: DistrictChunk): void {
    this.calls.push(`addDistrict ${chunk.district}`);
  }

  clear(): void {
    this.calls.push('clear');
    this.city = null;
  }

  setTime(t: number): void {
    this.time = t;
  }

  select(file: number | null): void {
    if (file === this.selected) return;
    this.selected = file;
    this.emit('select', { file });
  }

  setMode(mode: CameraMode): void {
    this.camera = { ...this.camera, mode };
    this.emit('mode', { mode });
  }

  getCamera(): CameraState {
    return this.camera;
  }

  setCamera(state: CameraState): void {
    const changed = state.mode !== this.camera.mode;
    this.camera = state;
    if (changed) this.emit('mode', { mode: state.mode });
    this.emit('camera', state);
  }

  overview(): void {
    this.calls.push('overview');
  }

  setFlyover(playing: boolean): void {
    this.emit('flyover', { playing });
  }

  setBackdrop(): void {
    this.calls.push('backdrop');
    this.emit('flyover', { playing: true });
  }

  setCovered(covered: { left: number; right: number }): void {
    this.covered = covered;
  }

  on<K extends keyof CityViewEvents>(event: K, fn: (e: CityViewEvents[K]) => void): () => void {
    this.#listeners[event].add(fn);
    return () => this.#listeners[event].delete(fn);
  }

  stats(): ReturnType<ICityView['stats']> {
    return { fps: 0, frameMs: 0, gpuMs: null, drawCalls: 0, triangles: 0 };
  }

  dispose(): void {
    this.calls.push('dispose');
  }
}
