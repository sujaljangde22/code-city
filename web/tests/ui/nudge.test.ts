import { describe, expect, it } from 'vitest';
import { nudge, type Nudge } from '../../src/app/nudge';
import type { CameraState } from '../../src/types';

const from: CameraState = { mode: 'orbit', position: [30, 40, 0], target: [0, 0, 0] };
const still: Nudge = { turn: 0, tilt: 0, right: 0, forward: 0, zoom: 1 };
const distance = ({ position: p, target: t }: CameraState): number => Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2]);
const close = (a: number[], b: number[]): void => a.forEach((n, i) => expect(n).toBeCloseTo(b[i], 6));

describe('nudge', () => {
  it('changes nothing when nothing is asked', () => {
    const same = nudge(from, still);
    close(same.position, from.position);
    close(same.target, from.target);
  });

  it('turns around the target at the same distance and height', () => {
    const turned = nudge(from, { ...still, turn: Math.PI / 2 });
    close(turned.position, [0, 40, -30]);
    expect(distance(turned)).toBeCloseTo(50, 6);
  });

  it('never tips over the top or under the ground', () => {
    expect(nudge(from, { ...still, tilt: 9 }).position[0]).toBeGreaterThan(0);
    expect(nudge(from, { ...still, tilt: -9 }).position[1]).toBeGreaterThan(0);
  });

  it('slides along the ground, forward being away from the camera', () => {
    const slid = nudge(from, { ...still, forward: 0.1 });
    close(slid.target, [-5, 0, 0]);
    close(slid.position, [25, 40, 0]);
    close(nudge(from, { ...still, right: 0.1 }).target, [0, 0, -5]);
  });

  it('zooms towards the target', () => {
    const near = nudge(from, { ...still, zoom: 0.5 });
    close(near.position, [15, 20, 0]);
  });
});
