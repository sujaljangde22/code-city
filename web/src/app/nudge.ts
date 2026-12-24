import type { CameraState } from '../types';

/** Camera movement for one frame, in radians, fractions of the viewing distance, and a zoom factor. */
export interface Nudge { turn: number; tilt: number; right: number; forward: number; zoom: number }

const MIN_PITCH = 0.06;
const MAX_PITCH = 1.5;

/** Moves an orbiting camera the way a drag would, for people who cannot drag. */
export function nudge(state: CameraState, by: Nudge): CameraState {
  const [tx, ty, tz] = state.target;
  const [x, y, z] = [state.position[0] - tx, state.position[1] - ty, state.position[2] - tz];
  const distance = Math.max(1, Math.hypot(x, y, z));
  const yaw = Math.atan2(x, z) + by.turn;
  const pitch = Math.min(MAX_PITCH, Math.max(MIN_PITCH, Math.asin(Math.min(1, y / distance)) + by.tilt));
  const reach = distance * by.zoom;
  const target: [number, number, number] = [
    tx + (by.right * Math.cos(yaw) - by.forward * Math.sin(yaw)) * distance,
    ty,
    tz - (by.right * Math.sin(yaw) + by.forward * Math.cos(yaw)) * distance,
  ];
  return {
    mode: 'orbit',
    target,
    position: [
      target[0] + Math.sin(yaw) * Math.cos(pitch) * reach,
      target[1] + Math.sin(pitch) * reach,
      target[2] + Math.cos(yaw) * Math.cos(pitch) * reach,
    ],
  };
}
