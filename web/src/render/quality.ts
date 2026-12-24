/** What each quality tier costs. The governor moves between them from measured frame times. */
export interface Tier {
  name: string;
  /** Upper limit for device pixels per CSS pixel. */
  pixelRatio: number;
  samples: number;
  /** Size of the first bloom level relative to the frame; 0 = no bloom. */
  bloomScale: number;
  /** Size of the reflection in the water relative to the frame; 0 = no reflection pass. */
  mirrorScale: number;
  shadowSize: number;
  interiors: boolean;
  /** Soft shade in corners and between towers, worked out from the depth of the picture. */
  shade: boolean;
  /** The plainest buildings and streets, no trees or cars, nothing that moves by itself, and a frame only when something has changed. */
  bare: boolean;
  /** Panels may blur the city behind them, which the browser does on every frame. */
  glass: boolean;
}

export const TIERS: readonly Tier[] = [
  { name: 'minimal', pixelRatio: 0.5, samples: 0, bloomScale: 0, mirrorScale: 0, shadowSize: 0, interiors: false, shade: false, bare: true, glass: false },
  { name: 'low', pixelRatio: 1, samples: 0, bloomScale: 0.5, mirrorScale: 0, shadowSize: 1024, interiors: false, shade: false, bare: false, glass: false },
  { name: 'medium', pixelRatio: 1, samples: 4, bloomScale: 0.5, mirrorScale: 0.35, shadowSize: 2048, interiors: true, shade: true, bare: false, glass: true },
  { name: 'high', pixelRatio: 1.5, samples: 4, bloomScale: 0.5, mirrorScale: 0.5, shadowSize: 4096, interiors: true, shade: true, bare: false, glass: true },
  { name: 'ultra', pixelRatio: 2, samples: 4, bloomScale: 0.5, mirrorScale: 0.5, shadowSize: 4096, interiors: true, shade: true, bare: false, glass: true },
];

const WINDOW = 45; // frames per decision
const LONG_ENOUGH = 1000; // ms: slow machines decide after this time, once they have drawn a few frames
const FEW = 10;
const TOO_SLOW = 21; // ms: clearly missing 60 frames a second
const CRAWL = 60; // ms: too slow to steer by
const IN_A_ROW = 4;
const SPARE = 7; // ms of GPU time: room for the next tier even if it costs twice as much
const GPU_IDLE = 9; // ms: slower frames with less GPU time than this are waiting for something else

/**
 * Chooses a tier. It steps down after a second of slow frames, or after a few in a row that crawl, and then by as many
 * tiers as the gap asks for. One long frame proves nothing: that is a debugger, a wake from sleep or a shader being
 * built. It steps up only when a GPU timer shows real headroom, because a frame time capped by the display says nothing
 * about how much is left. A tier that proved too slow is not tried again.
 */
export class Governor {
  private readonly frames = new Float64Array(WINDOW);
  private count = 0;
  private total = 0;
  /** Crawling frames without a faster one between them, and the fastest of these. */
  private crawling = 0;
  private fastest = Infinity;
  private ceiling = TIERS.length - 1;
  private pinned = false;

  constructor(public level: number) {}

  pin(level: number): void {
    this.level = level;
    this.pinned = true;
  }

  /** Returns true when the tier changed. `gpuMs` is null without a GPU timer. */
  frame(frameMs: number, gpuMs: number | null): boolean {
    if (this.pinned) return false;
    const drawing = gpuMs === null || gpuMs > GPU_IDLE;
    if (frameMs >= CRAWL) {
      this.fastest = Math.min(this.fastest, frameMs);
      if (++this.crawling === IN_A_ROW) {
        const tiers = 1 + Math.floor(Math.log2(this.fastest / CRAWL));
        return drawing ? this.stepDown(tiers) : this.restart();
      }
      if (frameMs >= LONG_ENOUGH) return false; // it would decide the window alone
    } else {
      this.crawling = 0;
      this.fastest = Infinity;
    }
    this.frames[this.count++] = frameMs;
    this.total += frameMs;
    if (this.count < WINDOW && (this.total < LONG_ENOUGH || this.count < FEW)) return false;
    const window = this.frames.subarray(0, this.count).sort();
    const median = window[this.count >> 1];
    if (median > TOO_SLOW && drawing) return this.stepDown(1);
    this.restart();
    if (gpuMs === null || gpuMs >= SPARE || median >= 17.5 || this.level >= this.ceiling) return false;
    this.level++;
    return true;
  }

  private stepDown(tiers: number): boolean {
    this.restart();
    if (this.level === 0) return false;
    this.ceiling = this.level - 1;
    this.level = Math.max(0, this.level - tiers);
    return true;
  }

  /** Forget what was measured: the page was hidden, or it draws something else now. */
  restart(): false {
    this.count = this.total = this.crawling = 0;
    this.fastest = Infinity;
    return false;
  }
}

/** Whether the driver's name gives away that a processor does the drawing. */
export const isSoftware = (renderer: string): boolean => /swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer);

/** A first guess that the governor then corrects. `renderer` is what the driver calls itself; it may say nothing. */
export function initialTier(maxTextureSize: number, coarsePointer: boolean, renderer: string): number {
  if (maxTextureSize < 4096 || isSoftware(renderer)) return 0;
  return coarsePointer ? 1 : 3;
}
