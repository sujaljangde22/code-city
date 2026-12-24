import { beforeEach, describe, expect, it } from 'vitest';
import { Clock } from '../../src/app/clock';

let frames: FrameRequestCallback[] = [];
let now = 0;
const scheduler = {
  requestAnimationFrame: (fn: FrameRequestCallback) => frames.push(fn),
  cancelAnimationFrame: () => void (frames = []),
};
/** Runs the clock for a while, at 50 frames a second unless told otherwise. */
function run(ms: number, frameMs = 20): void {
  for (const end = now + ms; now < end; now += frameMs) for (const frame of frames.splice(0)) frame(now);
}
const clock = (last: number, reduced = false): Clock => {
  const made = new Clock(() => reduced, scheduler);
  made.reset(last);
  return made;
};

beforeEach(() => (frames = []));

describe('Clock', () => {
  it('starts at the last snapshot, and plays from the beginning when it is at the end', () => {
    const c = clock(40);
    expect(c.time.value).toBe(40);
    c.play();
    expect(c.time.value).toBe(0);
    run(1000);
    expect(c.time.value).toBeGreaterThan(3);
    expect(c.time.value).toBeLessThan(5);
  });

  it('stops at the end by itself', () => {
    const c = clock(4);
    c.play();
    run(12_000);
    expect(c.time.value).toBe(4);
    expect(c.playing.value).toBe(false);
    expect(frames).toHaveLength(0);
  });

  it('takes as long on a slow machine as on a fast one', () => {
    const c = clock(40);
    c.play();
    run(5000, 500);
    expect(c.time.value).toBeGreaterThan(16);
  });

  it('resumes where it was after the page was hidden or the computer asleep', () => {
    const c = clock(40);
    c.play();
    run(1000);
    const before = c.time.value;
    now += 60_000;
    c.skipGap();
    run(40);
    expect(c.time.value - before).toBeLessThan(0.5);
    now += 60_000;
    run(20);
    expect(c.time.value - before).toBeLessThan(5);
  });

  it('comes to rest on a real snapshot when paused', () => {
    const c = clock(40);
    c.play();
    run(700);
    c.pause();
    run(400);
    expect(Number.isInteger(c.time.value)).toBe(true);
    expect(c.playing.value).toBe(false);
  });

  it('adds up quick steps and stays within the history', () => {
    const c = clock(10);
    c.step(-1);
    c.step(-1);
    c.step(-1);
    run(400);
    expect(c.time.value).toBe(7);
    c.step(99);
    run(400);
    expect(c.time.value).toBe(10);
  });

  it('jumps from snapshot to snapshot with reduced motion', () => {
    const c = clock(40, true);
    const seen = new Set<number>();
    c.play();
    for (let i = 0; i < 100; i++) {
      run(40);
      seen.add(c.time.value);
    }
    expect(c.time.value).toBeGreaterThan(8);
    expect([...seen].every(Number.isInteger)).toBe(true);
    c.seek(3);
    expect(c.time.value).toBe(3);
  });

  it('has nothing to play with a single snapshot', () => {
    const c = clock(0);
    c.play();
    expect(c.playing.value).toBe(false);
  });

  it('keeps speed within the offered steps', () => {
    const c = clock(10);
    for (let i = 0; i < 9; i++) c.changeSpeed(1);
    expect(c.speed.value).toBe(4);
    for (let i = 0; i < 9; i++) c.changeSpeed(-1);
    expect(c.speed.value).toBe(0.5);
  });
});
