import { signal } from './signal';

export const SPEEDS = [0.5, 1, 2, 4] as const;

/** Snapshots per second at speed 1: 120 snapshots take half a minute. */
const RATE = 4;
/** A short history still takes this long, or it would be over before it can be seen. */
const MIN_SECONDS = 8;
const SETTLE_MS = 180;
/** Slower frames than this are no frames: the computer was asleep. */
const LONGEST_FRAME_MS = 1000;

/**
 * Owns the position on the timeline. While playing it is fractional, so buildings grow smoothly;
 * at rest it is always a real snapshot.
 */
export class Clock {
  readonly time = signal(0);
  readonly playing = signal(false);
  readonly speed = signal<number>(1);
  #last = 0;
  /** Position while playing. With reduced motion only its whole part is shown. */
  #exact = 0;
  #frame: number | null = null;
  /** Time of the last frame; null when the loop starts anew. */
  #previous: number | null = null;
  #settle: { from: number; to: number; elapsed: number } | null = null;

  constructor(
    private readonly reducedMotion: () => boolean,
    private readonly scheduler: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'> = window,
  ) {}

  get last(): number {
    return this.#last;
  }

  /** Seconds the whole history takes at speed 1. */
  get duration(): number {
    return Math.max(MIN_SECONDS, this.#last / RATE);
  }

  reset(lastSnapshot: number, at = lastSnapshot): void {
    this.#stop();
    this.#last = lastSnapshot;
    this.time.value = this.#clamp(at);
  }

  play(): void {
    if (this.#last === 0) return;
    if (this.time.peek() >= this.#last) this.time.value = 0;
    this.#exact = this.time.peek();
    this.#settle = null;
    this.playing.value = true;
    this.#start();
  }

  pause(): void {
    if (!this.playing.peek()) return;
    this.playing.value = false;
    this.seek(Math.round(this.time.peek()));
  }

  toggle(): void {
    if (this.playing.peek()) this.pause();
    else this.play();
  }

  /** Follow a pointer: no animation, any fraction. */
  scrub(t: number): void {
    this.#stop();
    this.time.value = this.#clamp(t);
  }

  /** Come to rest on a snapshot. */
  seek(snapshot: number): void {
    const to = Math.round(this.#clamp(snapshot));
    this.playing.value = false;
    const from = this.time.peek();
    if (this.reducedMotion() || Math.abs(to - from) < 1e-6) {
      this.#stop();
      this.time.value = to;
      return;
    }
    this.#settle = { from, to, elapsed: 0 };
    this.#start();
  }

  /** The page was hidden or shown: resume from here instead of leaping ahead by the time in between. */
  skipGap(): void {
    this.#previous = null;
  }

  /** Steps from where the clock is heading, so quick key presses add up. */
  step(delta: number): void {
    this.seek((this.#settle?.to ?? Math.round(this.time.peek())) + delta);
  }

  changeSpeed(direction: 1 | -1): void {
    const at = SPEEDS.findIndex((s) => s === this.speed.peek()) + direction;
    this.speed.value = SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, at))];
  }

  #clamp(t: number): number {
    return Math.min(this.#last, Math.max(0, t));
  }

  #start(): void {
    this.#frame ??= this.scheduler.requestAnimationFrame(this.#tick);
  }

  #stop(): void {
    if (this.#frame !== null) this.scheduler.cancelAnimationFrame(this.#frame);
    this.#frame = null;
    this.#previous = null;
    this.#settle = null;
    this.playing.value = false;
  }

  #tick = (now: number): void => {
    const elapsed = this.#previous === null ? 0 : Math.min(LONGEST_FRAME_MS, Math.max(0, now - this.#previous));
    this.#frame = null;
    if (this.#settle) this.#approach(this.#settle, elapsed);
    else if (this.playing.peek()) this.#advance(elapsed);
    const moving = this.#settle !== null || this.playing.peek();
    this.#previous = moving ? now : null;
    if (moving) this.#start();
  };

  #approach(settle: { from: number; to: number; elapsed: number }, elapsedMs: number): void {
    settle.elapsed += elapsedMs;
    const p = Math.min(1, settle.elapsed / SETTLE_MS);
    if (p === 1) this.#settle = null;
    this.time.value = p === 1 ? settle.to : settle.from + (settle.to - settle.from) * (1 - (1 - p) ** 3);
  }

  #advance(elapsedMs: number): void {
    const rate = Math.min(RATE, this.#last / MIN_SECONDS) * this.speed.peek();
    this.#exact = Math.min(this.#last, this.#exact + (rate * elapsedMs) / 1000);
    if (this.#exact === this.#last) this.playing.value = false;
    this.time.value = this.reducedMotion() ? Math.floor(this.#exact) : this.#exact;
  }
}
