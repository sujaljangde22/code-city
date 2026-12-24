/** What each quality tier costs. The governor moves between them from measured frame times. */
export interface Tier {
  name: string;
  /** Upper limit for device pixels per CSS pixel. */
  pixelRatio: number;
  samples: number;
  bloomScale: number;
  /** Size of the reflection in the water relative to the frame; 0 = no reflection pass. */
  mirrorScale: number;
  shadowSize: number;
  interiors: boolean;
}

export const TIERS: readonly Tier[] = [
  { name: 'minimal', pixelRatio: 0.75, samples: 0, bloomScale: 0.25, mirrorScale: 0, shadowSize: 0, interiors: false },
  { name: 'low', pixelRatio: 1, samples: 0, bloomScale: 0.5, mirrorScale: 0, shadowSize: 1024, interiors: false },
  { name: 'medium', pixelRatio: 1, samples: 4, bloomScale: 0.5, mirrorScale: 0.35, shadowSize: 2048, interiors: true },
  { name: 'high', pixelRatio: 1.5, samples: 4, bloomScale: 0.5, mirrorScale: 0.5, shadowSize: 4096, interiors: true },
  { name: 'ultra', pixelRatio: 2, samples: 4, bloomScale: 0.5, mirrorScale: 0.5, shadowSize: 4096, interiors: true },
];

const WINDOW = 45; // frames per decision
const TOO_SLOW = 21; // ms: clearly missing 60 frames a second
const SPARE = 7; // ms of GPU time: room for the next tier even if it costs twice as much

/**
 * Chooses a tier. It steps down after one slow window and up only when a GPU timer shows real headroom, because
 * a frame time capped by the display says nothing about how much is left. A tier that proved too slow is not tried again.
 */
export class Governor {
  private readonly frames = new Float64Array(WINDOW);
  private count = 0;
  private ceiling = TIERS.length - 1;
  private pinned = false;

  constructor(public level: number) {}

  pin(level: number): void {
    this.level = level;
    this.pinned = true;
  }

  /** Returns true when the tier changed. `gpuMs` is null without a GPU timer. */
  frame(frameMs: number, gpuMs: number | null): boolean {
    // A hidden tab or a debugger pause is not a slow GPU.
    if (frameMs > 250 || this.pinned) return this.restart();
    this.frames[this.count++] = frameMs;
    if (this.count < WINDOW) return false;
    this.frames.sort();
    const median = this.frames[WINDOW >> 1];
    this.count = 0;
    if (median > TOO_SLOW && (gpuMs === null || gpuMs > 9) && this.level > 0) {
      this.ceiling = this.level - 1;
      this.level--;
      return true;
    }
    if (gpuMs !== null && gpuMs < SPARE && median < 17.5 && this.level < this.ceiling) {
      this.level++;
      return true;
    }
    return false;
  }

  restart(): false {
    this.count = 0;
    return false;
  }
}

/** A first guess that the governor then corrects. */
export function initialTier(maxTextureSize: number, coarsePointer: boolean): number {
  if (maxTextureSize < 4096) return 0;
  return coarsePointer ? 1 : 3;
}
