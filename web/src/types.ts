/** Contracts between the data, render and UI layers. See docs/FORMAT.md for the wire format. */

export const NONE = 0xffffffff;

/** Compressed rows: row i owns entries offsets[i] .. offsets[i + 1] - 1 of each column. */
export interface Csr { offsets: Uint32Array }

export interface CityMeta {
  engine: string;
  repo: { owner: string; name: string; head: string; branch: string };
  generatedAt: number;
  counts: Record<'commits' | 'mainline' | 'files' | 'authors' | 'excludedBinary' | 'excludedGenerated' | 'excludedByLimit', number>;
  params: Record<string, number>;
  timingsMs: Record<string, number>;
  warnings: string[];
  prediction?: { model: string; horizonDays: number; cutoff: number; inTrainingSet: boolean; withinTestedRange: boolean };
}

export interface City {
  partial: boolean;
  meta: CityMeta;
  strings: string[];
  fileCount: number;
  snapshotCount: number;
  snapshots: { time: Uint32Array; mainlineIndex: Uint32Array; sha: Uint8Array };
  dirs: { parent: Uint32Array; name: Uint32Array };
  districts: { dir: Uint32Array; firstFile: Uint32Array; fileCount: Uint32Array };
  files: { name: Uint32Array; dir: Uint32Array; maxBytes: Uint32Array; district: Uint16Array; lang: Uint8Array; flags: Uint8Array };
  /** Empty (all offsets 0) in a skeleton. */
  time: Csr & { snap: Uint8Array; loc: Uint32Array; complexity: Uint16Array; functions: Uint16Array };
  heat: Csr & { snap: Uint8Array; churn: Uint32Array; commits: Uint16Array; fixes: Uint16Array };
  authors: Csr & { author: Uint32Array; commits: Uint16Array; distinct: Uint16Array };
  imports: { src: Uint32Array; dst: Uint32Array; from: Uint8Array; to: Uint8Array };
  coupling: { a: Uint32Array; b: Uint32Array; together: Uint16Array; strength: Uint16Array; kind: Uint8Array };
  paths: Csr & { snap: Uint8Array; path: Uint32Array };
  /** NaN = not scored; null = no prediction in this file. */
  prediction: Float32Array | null;
}

export interface DistrictChunk {
  district: number;
  firstFile: number;
  time: City['time'];
}

export type CameraMode = 'orbit' | 'walk';

/** Plain numbers so it can go in a URL. */
export interface CameraState {
  mode: CameraMode;
  position: [number, number, number];
  /** Orbit: the point looked at. Walk: [yaw, pitch, 0] in radians. */
  target: [number, number, number];
}

export interface CityViewEvents {
  hover: { file: number | null; x: number; y: number };
  select: { file: number | null };
  mode: { mode: CameraMode };
  /** Fired at most ~5 times a second while the camera moves, and once when it stops. */
  camera: CameraState;
  flyover: { playing: boolean };
  /** The machine can or cannot also blur the city behind the panels. */
  glass: { affordable: boolean };
  contextlost: Record<string, never>;
  /** The scene is drawn again after a lost context. */
  contextrestored: Record<string, never>;
}

/** Everything the UI may ask of the renderer. Implemented by `render/CityView.ts`. */
export interface ICityView {
  /** The browser draws on the processor, because there is no graphics card it can use. */
  readonly software: boolean;
  /** Whether there is time in a frame to blur the city behind the panels. */
  readonly glass: boolean;
  /** Replace the city. `keepCamera` is for swapping a finished city over its own partial one. */
  setCity(city: City, options?: { keepCamera?: boolean }): Promise<void>;
  /** Raise one district of a partial city. */
  addDistrict(chunk: DistrictChunk): void;
  clear(): void;
  /** Fractional snapshot index, 0 .. snapshotCount - 1. */
  setTime(t: number): void;
  select(file: number | null, options?: { focus?: boolean }): void;
  setMode(mode: CameraMode): void;
  getCamera(): CameraState;
  setCamera(state: CameraState, options?: { animate?: boolean }): void;
  /** Frame the whole city: the view `setCity` starts from. */
  overview(options?: { animate?: boolean }): void;
  setFlyover(playing: boolean): void;
  /** A slow, endless shot of the skyline with room above it, for behind the start page. Ends as a flyover does.
   * Asking again while it runs changes nothing. */
  setBackdrop(options?: { animate?: boolean }): void;
  /** CSS pixels at either side that panels cover. What the camera circles is shown in the middle of the rest. */
  setCovered(covered: { left: number; right: number }): void;
  on<K extends keyof CityViewEvents>(event: K, fn: (e: CityViewEvents[K]) => void): () => void;
  /** Last second of real frames. */
  stats(): { fps: number; frameMs: number; gpuMs: number | null; drawCalls: number; triangles: number };
  dispose(): void;
}
