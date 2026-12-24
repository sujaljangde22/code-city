import type { App } from '../app/app';
import type { Nudge } from '../app/nudge';

type Move = keyof Nudge;
/** Change per second while a key is held. */
const TURN: Record<string, [Move, number]> = {
  ArrowLeft: ['turn', -1.1], ArrowRight: ['turn', 1.1], ArrowUp: ['tilt', 0.7], ArrowDown: ['tilt', -0.7],
};
const SLIDE: Record<string, [Move, number]> = {
  ArrowLeft: ['right', -0.5], ArrowRight: ['right', 0.5], ArrowUp: ['forward', 0.5], ArrowDown: ['forward', -0.5],
};
const ZOOM: Record<string, [Move, number]> = { '+': ['zoom', -1], '=': ['zoom', -1], '-': ['zoom', 1] };

/** Orbiting without a mouse. On foot the renderer reads the same arrows itself. */
export function bindCameraKeys(app: App, canvas: HTMLCanvasElement): void {
  const held = new Map<string, [Move, number]>();
  let frame: number | null = null;
  let previous = 0;

  const tick = (now: number): void => {
    frame = null;
    if (held.size === 0) return;
    const seconds = Math.min(0.05, (now - previous) / 1000);
    previous = now;
    const by: Nudge = { turn: 0, tilt: 0, right: 0, forward: 0, zoom: 1 };
    for (const [move, speed] of held.values()) {
      if (move === 'zoom') by.zoom *= Math.exp(speed * seconds);
      else by[move] += speed * seconds;
    }
    app.nudgeCamera(by);
    frame = requestAnimationFrame(tick);
  };

  window.addEventListener('keydown', (event) => {
    const free = event.target === document.body || event.target === canvas;
    if (!free || event.ctrlKey || event.metaKey || event.altKey) return;
    if (app.screen.peek().kind !== 'exploring' || app.mode.peek() !== 'orbit') return;
    const move = (event.shiftKey ? SLIDE : TURN)[event.key] ?? (app.shortcutsEnabled.peek() ? ZOOM[event.key] : undefined);
    if (!move) return;
    event.preventDefault();
    held.set(event.code, move);
    if (frame === null) {
      previous = performance.now();
      frame = requestAnimationFrame(tick);
    }
  });
  window.addEventListener('keyup', (event) => held.delete(event.code));
  window.addEventListener('blur', () => held.clear());
}
