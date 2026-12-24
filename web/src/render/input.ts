import type { Rig } from './camera/rig';

/** What the canvas asks of the view, in CSS pixels relative to the canvas. */
interface InputHandlers {
  click(x: number, y: number): void;
  /** Ground point under a pixel, for zooming towards the cursor. */
  wheel(x: number, y: number, factor: number): void;
  pointer(x: number, y: number): void;
  leave(): void;
  /** Any deliberate input, before it is handled. */
  touch(): void;
}

const TURN = 0.0052; // radians per pixel
const LOOK = 0.0022;
const CLICK_SLOP = 6;
const CLICK_TIME = 600;

/** Mouse, touch and keyboard on the canvas. Keyboard is only used on foot, so the page keeps its own shortcuts. */
export class Input {
  private readonly abort = new AbortController();
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private readonly keys = new Set<string>();
  private down = { x: 0, y: 0, time: 0, travel: 0 };

  constructor(private readonly canvas: HTMLCanvasElement, private readonly rig: Rig, private readonly on: InputHandlers) {
    const options = { signal: this.abort.signal };
    canvas.style.touchAction = 'none';
    canvas.addEventListener('pointerdown', this.pointerDown, options);
    canvas.addEventListener('pointermove', this.pointerMove, options);
    canvas.addEventListener('pointerup', this.pointerUp, options);
    canvas.addEventListener('pointercancel', this.pointerUp, options);
    canvas.addEventListener('pointerleave', () => this.on.leave(), options);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), options);
    canvas.addEventListener('wheel', this.wheel, { ...options, passive: false });
    window.addEventListener('keydown', this.keyDown, options);
    window.addEventListener('keyup', this.keyUp, options);
    window.addEventListener('blur', () => this.releaseKeys(), options);
    document.addEventListener('pointerlockchange', () => this.releaseKeys(), options);
  }

  get locked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  /** Works only from a user gesture; without one the walker looks around by dragging. */
  lock(): void {
    if (this.locked || typeof this.canvas.requestPointerLock !== 'function' || !navigator.userActivation?.isActive) return;
    // Refused locks (an embedding page, or Escape a moment ago) leave dragging, so there is nothing to report.
    Promise.resolve(this.canvas.requestPointerLock()).catch(() => undefined);
  }

  unlock(): void {
    if (this.locked) document.exitPointerLock();
    this.releaseKeys();
  }

  private pointerDown = (e: PointerEvent): void => {
    const p = local(e);
    this.on.touch();
    this.pointers.set(e.pointerId, p);
    this.down = { ...p, time: performance.now(), travel: this.pointers.size > 1 ? Infinity : 0 };
    if (this.rig.mode === 'walk' && e.pointerType === 'mouse' && !this.locked) this.lock();
    if (!this.locked) this.canvas.setPointerCapture(e.pointerId);
  };

  private pointerMove = (e: PointerEvent): void => {
    if (this.locked) {
      this.rig.walk.look(e.movementX * LOOK, e.movementY * LOOK);
      return;
    }
    const p = local(e);
    const last = this.pointers.get(e.pointerId);
    if (!last) {
      this.on.pointer(p.x, p.y);
      return;
    }
    const dx = p.x - last.x;
    const dy = p.y - last.y;
    this.down.travel += Math.abs(dx) + Math.abs(dy);
    const other = this.pointers.size === 2 ? [...this.pointers].find(([id]) => id !== e.pointerId)?.[1] : undefined;
    last.x = p.x;
    last.y = p.y;
    if (this.down.travel < CLICK_SLOP) return;
    if (this.rig.mode === 'walk') {
      this.rig.walk.look(-dx * LOOK * 1.6, -dy * LOOK * 1.6);
      return;
    }
    const { orbit } = this.rig;
    const scale = orbit.metresPerPixel(this.canvas.clientHeight);
    if (other) {
      // Two fingers: each move carries half of the pan and changes the spread between them.
      const before = Math.hypot(p.x - dx - other.x, p.y - dy - other.y);
      const after = Math.hypot(p.x - other.x, p.y - other.y);
      if (before > 0 && after > 0) orbit.zoom(before / after);
      orbit.pan((-dx * scale) / 2, (dy * scale) / 2);
    } else if (e.buttons & 2 || e.buttons & 4 || e.shiftKey) {
      orbit.pan(-dx * scale, dy * scale * 1.4);
    } else {
      orbit.turn(dx * TURN, dy * TURN);
    }
  };

  private pointerUp = (e: PointerEvent): void => {
    const known = this.pointers.delete(e.pointerId);
    if (!known || e.type === 'pointercancel' || e.button !== 0) return;
    if (this.down.travel >= CLICK_SLOP || performance.now() - this.down.time > CLICK_TIME) return;
    if (this.locked) this.on.click(this.canvas.clientWidth / 2, this.canvas.clientHeight / 2);
    else this.on.click(this.down.x, this.down.y);
  };

  private wheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.on.touch();
    if (this.rig.mode === 'walk') return;
    const p = local(e);
    const pixels = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
    this.on.wheel(p.x, p.y, Math.exp(Math.max(-120, Math.min(120, pixels)) * (e.ctrlKey ? 0.011 : 0.0019)));
  };

  private keyDown = (e: KeyboardEvent): void => {
    if (!MOVES.has(e.code) || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    // Other keys belong to the page: pausing history or leaving the flyover must not end it twice.
    if (this.rig.flying) this.on.touch();
    if (this.rig.mode !== 'walk') return;
    e.preventDefault();
    this.keys.add(e.code);
    this.applyKeys();
  };

  private keyUp = (e: KeyboardEvent): void => {
    if (this.keys.delete(e.code)) this.applyKeys();
  };

  private releaseKeys(): void {
    this.keys.clear();
    this.applyKeys();
  }

  private applyKeys(): void {
    const has = (...codes: string[]): number => (codes.some((c) => this.keys.has(c)) ? 1 : 0);
    const { input } = this.rig.walk;
    input.forward = has('KeyW', 'ArrowUp') - has('KeyS', 'ArrowDown');
    input.right = has('KeyD', 'ArrowRight') - has('KeyA', 'ArrowLeft');
    input.run = has('ShiftLeft', 'ShiftRight') === 1;
  }

  dispose(): void {
    this.unlock();
    this.abort.abort();
  }
}

const MOVES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);

/** Relative to the canvas, which is always the target here. Unlike a stored rectangle this survives the page moving it. */
const local = (e: MouseEvent): { x: number; y: number } => ({ x: e.offsetX, y: e.offsetY });

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}
