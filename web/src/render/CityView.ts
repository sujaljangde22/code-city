import { LinearSRGBColorSpace, PerspectiveCamera, Plane, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, type Object3D } from 'three';
import { CityWorker } from '../data/client';
import type { BuiltCity } from '../data/cityWorker';
import { smokeShown } from '../data/state';
import type { CameraMode, CameraState, City, CityViewEvents, DistrictChunk, ICityView } from '../types';
import { Rig } from './camera/rig';
import { CityScene, type FrameInfo } from './CityScene';
import { Input } from './input';
import { Backdrop } from './backdrop';
import { loadSignFont } from './labels';
import { Mirror } from './mirror';
import { Picker } from './picker';
import { Post } from './post';
import { Governor, initialTier, isSoftware, TIERS, type Tier } from './quality';
import { Shadow } from './shadow';
import { Sky } from './sky';
import { GpuTimer } from './timer';
import { Uniforms } from './uniforms';

const EXPOSURE = 1.25;
/** How long signs take to fade in or out, with some to spare. */
const SETTLE_MS = 1000;

/** What the driver calls itself. Browsers may hide it. */
function rendererName(gl: WebGL2RenderingContext): string {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

type Listener<K extends keyof CityViewEvents> = (event: CityViewEvents[K]) => void;

/** The renderer behind the page: owns the canvas, the frame loop and everything on the GPU. */
export class CityView implements ICityView {
  readonly software: boolean;
  private readonly renderer: WebGLRenderer;
  private readonly camera = new PerspectiveCamera(42, 1, 1, 20_000);
  private readonly scene = new Scene();
  private readonly uniforms = new Uniforms();
  private readonly worker = new CityWorker();
  private readonly sky: Sky;
  private readonly post: Post;
  private readonly shadow: Shadow;
  private readonly mirror: Mirror;
  private readonly picker: Picker;
  private readonly timer: GpuTimer;
  private readonly rig: Rig;
  private readonly input: Input;
  private readonly governor: Governor;
  private readonly resizer: ResizeObserver;
  private readonly motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly listeners = new Map<keyof CityViewEvents, Set<(event: never) => void>>();
  private readonly frames = new Float64Array(120);
  private frameCount = 0;
  private city: CityScene | null = null;
  /** Bumped by every setCity and clear, so that work for an abandoned city is dropped. */
  private epoch = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private raf = 0;
  private last = 0;
  /** As asked for; the city on screen may end earlier. */
  private wantedTime = 0;
  private lost = false;
  /** Drawing waits until the shaders are ready; compiling them inside a frame would freeze the page. */
  private ready = false;
  private restoring = false;
  private disposed = false;
  private shadowsStale = true;
  private width = 1;
  private height = 1;
  private covered = { left: 0, right: 0 };
  private readonly frameInfo: FrameInfo = { dt: 0, camera: this.camera, width: 1, height: 1, onFoot: false, flying: false, still: false };
  /** `stale`: what lies under the cursor may have changed since the last pick. */
  private readonly cursor = { x: 0, y: 0, inside: false, moved: false, stale: false };
  /** For drawing on demand: something changed that `seen` does not cover, what the last frame showed, and until when to go on. */
  private touched = true;
  private readonly seen = new Float64Array(34);
  private drawUntil = 0;
  private drew = false;
  private hovered: number | null = null;
  private readonly raycaster = new Raycaster();
  private readonly ndc = new Vector2();
  private readonly streetLevel = new Plane(new Vector3(0, 1, 0), 0);
  private readonly hit = new Vector3();
  private readonly finished = new Uint8Array(4);

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = LinearSRGBColorSpace; // the last pass encodes sRGB itself
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.info.autoReset = false;
    this.renderer.sortObjects = true;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    this.timer = new GpuTimer(gl);
    this.sky = new Sky(this.uniforms);
    this.scene.add(this.sky.mesh);
    this.scene.matrixWorldAutoUpdate = false; // everything is placed in world space by its shader
    this.post = new Post(this.uniforms);
    this.shadow = new Shadow(this.uniforms);
    this.mirror = new Mirror(this.uniforms);
    this.picker = new Picker(this.renderer);
    this.rig = new Rig(this.camera, {
      mode: (mode) => this.emit('mode', { mode }),
      flyover: (playing) => this.emit('flyover', { playing }),
    }, () => this.emit('camera', this.rig.getState()));
    this.rig.orbit.overview(1.6);
    this.input = new Input(canvas, this.rig, {
      click: (x, y) => this.picker.request(x, y, (file) => this.choose(file)),
      wheel: (x, y, factor) => this.rig.orbit.zoom(factor, this.groundAt(x, y) ?? undefined),
      pointer: (x, y) => Object.assign(this.cursor, { x, y, inside: true, moved: true, stale: true }),
      leave: () => this.leave(),
      touch: () => this.rig.endShot(),
    });
    const name = rendererName(gl);
    this.software = isSoftware(name);
    this.governor = new Governor(initialTier(this.renderer.capabilities.maxTextureSize, window.matchMedia('(pointer: coarse)').matches, name));
    this.applyTier();
    this.applyMotionPreference();
    this.motion.addEventListener('change', this.applyMotionPreference);
    document.addEventListener('visibilitychange', this.visibilityChanged);
    canvas.addEventListener('webglcontextlost', this.contextLost);
    canvas.addEventListener('webglcontextrestored', this.contextRestored);
    this.resizer = new ResizeObserver(() => this.resize());
    this.resizer.observe(canvas);
    this.resize();
    void this.compile([]).then(() => (this.ready = true));
    this.raf = requestAnimationFrame(this.frame);
  }

  /** Build the shaders of everything given, and of what is always there, in parallel to the page. */
  private compile(objects: readonly Object3D[]): Promise<unknown> {
    const stage = new Scene(); // never drawn: it only lists the meshes, which keep their own parents
    stage.children.push(this.sky.mesh, ...this.post.swatches, ...objects);
    return this.renderer.compileAsync(stage, this.camera);
  }

  async setCity(city: City, options: { keepCamera?: boolean } = {}): Promise<void> {
    const epoch = ++this.epoch;
    const work = Promise.all([this.worker.build(city), loadSignFont()]).then(async ([built]) => {
      if (epoch !== this.epoch || this.disposed) return;
      await this.show(city, built, options.keepCamera ?? false);
    });
    this.chain = work.catch(() => undefined);
    await work;
  }

  private async show(city: City, built: BuiltCity, keepCamera: boolean): Promise<void> {
    const { epoch } = this;
    const scene = new CityScene(city, built, this.uniforms);
    // Also why a dropped city is only disposed afterwards: nothing deletes a program that is still being linked.
    await this.compile(scene.everything);
    if (epoch !== this.epoch || this.disposed) {
      scene.dispose();
      return;
    }
    const previous = this.city;
    const same = keepCamera && previous !== null && previous.isSameCity(city);
    const selected = same ? previous.selected : null;
    if (previous) this.scene.remove(previous.group);
    this.city = scene;
    scene.show(this.uniforms.uClock.value, this.still, same ? previous.revealTimes() : null);
    previous?.dispose();
    this.scene.add(scene.group);
    this.picker.setMeshes(scene.pickMeshes);
    this.shadow.setCity(scene.depthMeshes, scene.layout.width, scene.layout.depth, scene.tallest);
    this.mirror.setMeshes(scene.mirrored);
    this.shadowsStale = this.touched = true;
    this.governor.restart(); // the first frames of a city upload it
    this.applyTime(Math.min(this.wantedTime, city.snapshotCount - 1));
    this.rig.setCity(
      { width: scene.layout.width, depth: scene.layout.depth, tallest: scene.tallest, skyline: scene.skyline },
      scene.walkWorld(() => this.uniforms.uTime.value),
      keepCamera,
      this.freeAspect,
    );
    this.hover(null);
    if (selected !== null) this.link(selected);
    else this.unselect();
  }

  addDistrict(chunk: DistrictChunk): void {
    const { epoch } = this;
    this.chain = this.chain.then(async () => {
      if (epoch !== this.epoch || !this.city) return;
      const built = await this.worker.district(chunk);
      if (epoch !== this.epoch || !this.city) return;
      this.city.addDistrict(chunk.district, built, this.uniforms.uClock.value, this.still);
      this.shadowsStale = this.touched = true;
    }).catch((error: unknown) => {
      // One bad chunk leaves empty plots until the finished city replaces them.
      console.error('district chunk dropped', error);
    });
  }

  clear(): void {
    this.epoch++;
    this.unselect();
    this.hover(null);
    this.rig.endShot();
    this.picker.setMeshes([]);
    this.shadow.setCity([], 0, 0, 0);
    this.mirror.setMeshes([]);
    this.touched = true;
    if (!this.city) return;
    this.scene.remove(this.city.group);
    this.city.dispose();
    this.city = null;
  }

  setTime(t: number): void {
    this.wantedTime = Math.max(0, Number.isFinite(t) ? t : 0);
    const time = Math.min(this.city ? this.city.city.snapshotCount - 1 : Infinity, this.wantedTime);
    if (time === this.uniforms.uTime.value) return;
    this.applyTime(time);
    this.shadowsStale = true;
    this.city?.timeChanged(time);
  }

  private applyTime(time: number): void {
    this.uniforms.uTime.value = time;
    this.uniforms.uSmoke.value = this.city ? smokeShown(time, this.city.city.snapshotCount) : 0;
  }

  select(file: number | null, options: { focus?: boolean } = {}): void {
    if (!this.city || (file !== null && (file < 0 || file >= this.city.city.fileCount))) return;
    if (file !== this.city.selected) {
      if (file === null) this.unselect();
      else this.link(file);
      this.emit('select', { file });
    }
    if (file !== null && options.focus) {
      const { target, distance, yaw } = this.city.focusOf(file, this.uniforms.uTime.value, this.rig.orbit.angles);
      this.rig.focus(target, distance, yaw);
    }
  }

  private choose(file: number | null): void {
    this.select(file);
  }

  private unselect(): void {
    this.city?.select(null, this.uniforms.uTime.value);
    this.touched = true;
  }

  /** Mark the file at once; its roads arrive a moment later from the worker. */
  private link(file: number): void {
    const scene = this.city!;
    const request = scene.select(file, this.uniforms.uTime.value);
    this.touched = true;
    if (!request) return;
    this.worker.routes(request).then(
      (streets) => {
        if (this.city !== scene || scene.selected !== file) return;
        scene.setStreets(streets);
        this.touched = true;
      },
      (error: unknown) => console.error('roads could not be drawn', error),
    );
  }

  setMode(mode: CameraMode): void {
    this.rig.setMode(mode);
    if (mode === 'walk') this.input.lock();
    else this.input.unlock();
  }

  getCamera(): CameraState {
    return this.rig.getState();
  }

  setCamera(state: CameraState, options: { animate?: boolean } = {}): void {
    if (![...state.position, ...state.target].every(Number.isFinite)) return;
    this.rig.setState(state, options.animate ?? false);
    if (state.mode === 'orbit') this.input.unlock();
  }

  overview(options: { animate?: boolean } = {}): void {
    this.input.unlock();
    this.rig.overview(this.freeAspect, options.animate ?? false);
  }

  /** Of the part of the picture that no panel covers. */
  private get freeAspect(): number {
    return this.camera.aspect * Math.max(0.4, 1 - (this.covered.left + this.covered.right) / this.width);
  }

  setFlyover(playing: boolean): void {
    if (!playing) this.rig.endShot();
    else if (this.city && !this.rig.flying) {
      this.input.unlock();
      this.rig.play(this.city.flyover(this.uniforms.uTime.value));
    }
  }

  setBackdrop(options: { animate?: boolean } = {}): void {
    const { city, rig } = this;
    if (!city || (rig.playing instanceof Backdrop && rig.playing.city === city)) return;
    this.input.unlock();
    rig.play(new Backdrop(city, () => this.camera.aspect, !this.motion.matches), options.animate ?? false);
  }

  setCovered(covered: { left: number; right: number }): void {
    this.covered = covered;
    this.rig.setAside((covered.left - covered.right) / this.width);
    this.touched = true;
  }

  on<K extends keyof CityViewEvents>(event: K, fn: Listener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn as (event: never) => void);
    return () => set.delete(fn as (event: never) => void);
  }

  private emit<K extends keyof CityViewEvents>(event: K, value: CityViewEvents[K]): void {
    for (const fn of this.listeners.get(event) ?? []) (fn as Listener<K>)(value);
  }

  stats(): { fps: number; frameMs: number; gpuMs: number | null; drawCalls: number; triangles: number } {
    let sum = 0;
    let count = 0;
    for (let i = 1; i <= Math.min(this.frameCount, this.frames.length) && sum < 1000; i++) {
      sum += this.frames[(this.frameCount - i) % this.frames.length];
      count++;
    }
    const frameMs = count > 0 ? sum / count : 0;
    const { calls, triangles } = this.renderer.info.render;
    return { fps: frameMs > 0 ? 1000 / frameMs : 0, frameMs, gpuMs: this.timer.lastMs, drawCalls: calls, triangles };
  }

  // For benchmarks and tests: the same work every frame, and knowing when it is finished

  /** Stop adapting and stay on one quality tier. */
  pinQuality(tier: number): void {
    this.governor.pin(tier);
    this.applyTier();
  }

  /** Stop the frame loop; `step` draws from now on. */
  takeOver(): void {
    cancelAnimationFrame(this.raf);
  }

  /**
   * Draw one frame and wait until the GPU has finished it. Returns the milliseconds that took. Reading a pixel is the
   * only way to wait: a browser may return from `finish` early.
   */
  step(dt: number): number {
    const start = performance.now();
    this.render(dt);
    this.renderer.setRenderTarget(null);
    const gl = this.renderer.getContext();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.finished);
    return performance.now() - start;
  }

  /** Geometries and textures three.js still holds. */
  memory(): { geometries: number; textures: number } {
    const { geometries, textures } = this.renderer.info.memory;
    return { geometries, textures };
  }

  /** Where a file's building stands. */
  placeOf(file: number): { x: number; z: number } | null {
    const rects = this.city?.layout.buildings;
    return rects ? { x: rects[file * 4], z: rects[file * 4 + 1] } : null;
  }

  turn(radians: number): void {
    this.rig.orbit.turn(-radians, 0);
  }

  buildInfo(): { timings: BuiltCity['timings']; textureBytes: number } | null {
    return this.city?.buildInfo ?? null;
  }

  // Frame loop

  private frame = (now: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    const elapsed = this.last === 0 ? 16 : now - this.last;
    this.last = now;
    if (this.lost || !this.ready) return;
    this.frames[this.frameCount++ % this.frames.length] = elapsed;
    // The time between two frames is what the first of them took, if that one was drawn.
    if (this.drew && this.governor.frame(elapsed, this.timer.lastMs)) this.applyTier();
    const dt = Math.min(elapsed, 100) / 1000;
    this.advance(dt);
    this.drew = !this.still || this.changed(now);
    if (this.drew) this.draw(dt);
    if (this.city) this.trackCursor();
    if (this.restoring) {
      this.restoring = false;
      this.emit('contextrestored', {});
    }
  };

  /** Nothing moves by itself: the visitor prefers it so, or this machine is too slow for it. */
  private get still(): boolean {
    return this.motion.matches || this.tier.bare;
  }

  private advance(dt: number): void {
    this.rig.update(dt);
    this.placeCamera();
  }

  /** Whether a frame would look different from the last one drawn. Says yes for a while longer, until signs have settled. */
  private changed(now: number): boolean {
    const { camera, uniforms, seen } = this;
    let changed = this.touched;
    const note = (value: number, i: number): void => {
      changed ||= Math.abs(value - seen[i]) > 1e-4;
    };
    const state = [...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, uniforms.uTime.value, uniforms.uHover.value];
    state.forEach(note);
    if (changed) {
      seen.set(state);
      this.touched = false;
      this.drawUntil = now + SETTLE_MS;
    }
    return now < this.drawUntil;
  }

  private render(dt: number): void {
    this.advance(dt);
    this.draw(dt);
    if (this.city) this.trackCursor();
  }

  private draw(dt: number): void {
    const { renderer, uniforms, camera, city, still, tier } = this;
    if (!still) uniforms.uClock.value += dt; // water, flames, smoke and blinking lights all follow this clock
    // Eyes adapt: the streets get brighter once you stand in them.
    const nearGround = 1 - Math.min(1, Math.max(0, (camera.position.y - 6) / 60));
    this.post.exposure = EXPOSURE * (1 + 0.3 * nearGround);
    const { frameInfo } = this;
    frameInfo.dt = dt;
    frameInfo.width = this.width;
    frameInfo.height = this.height;
    frameInfo.onFoot = this.rig.mode === 'walk';
    frameInfo.flying = this.rig.flying;
    frameInfo.still = still;
    city?.update(frameInfo);
    renderer.info.reset();
    this.timer.begin();
    renderer.autoClear = false;
    if (city && (this.shadowsStale || city.isRising(uniforms.uClock.value))) {
      city.face(null, tier.bare);
      this.shadow.render(renderer);
      this.shadowsStale = false;
    }
    city?.renderMaps(renderer);
    if (city) {
      const { x, z } = camera.position;
      city.face(camera.position, tier.bare);
      this.mirror.render(renderer, camera, Math.abs(x) < city.layout.width / 2 && Math.abs(z) < city.layout.depth / 2);
    }
    renderer.setRenderTarget(this.post.target);
    renderer.clear();
    renderer.render(this.scene, camera);
    this.post.render(renderer);
    this.timer.end();
    this.cursor.stale = true;
  }

  private placeCamera(): void {
    const { camera, uniforms } = this;
    // The closest thing in view is about as far as the camera is high; more range near zero is wasted precision.
    camera.near = Math.min(6, Math.max(0.12, camera.position.y * 0.05));
    camera.far = 24_000;
    uniforms.uNearFar.value.set(camera.near, camera.far);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    uniforms.uInverseView.value.extractRotation(camera.matrixWorld);
    const tan = Math.tan((camera.fov * Math.PI) / 360);
    uniforms.uTanHalfFov.value.set(tan * camera.aspect, tan);
    uniforms.uLensShift.value = camera.filmOffset / camera.getFilmWidth();
    uniforms.uPixelAngle.value = (2 * tan) / uniforms.uResolution.value.y;
  }

  private trackCursor(): void {
    const { cursor, picker } = this;
    const walking = this.input.locked;
    const x = walking ? this.width / 2 : cursor.x;
    const y = walking ? this.height / 2 : cursor.y;
    if ((cursor.inside || walking) && cursor.stale && !picker.busy && !this.rig.flying) {
      picker.request(x, y, this.pointAt);
      cursor.stale = false;
    }
    picker.update(this.camera, this.width, this.height);
  }

  private pointAt = (file: number | null): void => {
    if (this.cursor.inside || this.input.locked) this.hover(file);
  };

  private leave(): void {
    this.cursor.inside = false;
    this.hover(null);
  }

  private hover(file: number | null): void {
    const { cursor } = this;
    if (file === this.hovered && !(file !== null && cursor.moved)) return;
    cursor.moved = false;
    this.hovered = file;
    this.uniforms.uHover.value = file ?? -1;
    this.canvas.style.cursor = file === null ? '' : 'pointer';
    const { locked } = this.input;
    this.emit('hover', { file, x: locked ? this.width / 2 : cursor.x, y: locked ? this.height / 2 : cursor.y });
  }

  private groundAt(x: number, y: number): Vector3 | null {
    this.ndc.set((x / this.width) * 2 - 1, 1 - (y / this.height) * 2);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    return this.raycaster.ray.intersectPlane(this.streetLevel, this.hit);
  }

  // Size and quality

  get glass(): boolean {
    return this.tier.glass;
  }

  private get tier(): Tier {
    return TIERS[this.governor.level];
  }

  private applyTier(): void {
    const { tier } = this;
    this.emit('glass', { affordable: tier.glass });
    this.shadow.setSize(Math.min(tier.shadowSize, this.renderer.capabilities.maxTextureSize));
    this.uniforms.uInteriors.value = tier.interiors ? 1 : 0;
    this.uniforms.uGrain.value = tier.bare ? 0 : 1;
    this.shadowsStale = true;
    this.applyStillness();
    this.resize();
  }

  private resize(): void {
    const { clientWidth, clientHeight } = this.canvas;
    this.width = Math.max(1, clientWidth);
    this.height = Math.max(1, clientHeight);
    const { tier } = this;
    const screen = window.devicePixelRatio || 1;
    const ratio = tier.pixelRatio < 1 ? Math.min(screen, 1) * tier.pixelRatio : Math.min(screen, tier.pixelRatio);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.width, this.height, false);
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.uniforms.uResolution.value.set(w, h);
    this.post.configure({ width: w, height: h, samples: tier.samples, bloomScale: tier.bloomScale, shade: tier.shade });
    this.mirror.configure(w, h, tier.mirrorScale);
    this.camera.aspect = this.width / this.height;
    this.setCovered(this.covered);
    this.touched = true;
  }

  private applyMotionPreference = (): void => {
    this.rig.reducedMotion = this.motion.matches;
    this.applyStillness();
  };

  private applyStillness(): void {
    const { still } = this;
    this.rig.orbit.smooth = !still; // easing would spread every step over many slow frames
    this.rig.walk.bob = !still;
    if (still) this.city?.finishRising(this.uniforms.uClock.value);
    this.touched = true;
  }

  /** No frames run while the page is hidden. The gap is not a slow frame, and neither are the ones around it. */
  private visibilityChanged = (): void => {
    this.last = 0;
    this.drew = false;
    this.governor.restart();
    this.touched = true;
  };

  private contextLost = (event: Event): void => {
    event.preventDefault(); // or the browser will not restore it
    this.lost = true;
    this.ready = false;
    this.picker.reset();
    this.emit('contextlost', {});
  };

  /** three.js uploads its own objects again; what this class baked or created by hand has to be redone here. */
  private contextRestored = (): void => {
    this.renderer.setClearColor(0x000000, 0); // three.js goes back to its default
    this.timer.reset();
    this.picker.reset();
    this.city?.contextRestored();
    this.shadowsStale = true;
    this.lost = false;
    this.governor.restart();
    void this.compile(this.city?.everything ?? []).then(() => {
      if (this.lost || this.disposed) return;
      this.ready = this.restoring = this.touched = true;
    });
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.clear();
    this.resizer.disconnect();
    this.motion.removeEventListener('change', this.applyMotionPreference);
    document.removeEventListener('visibilitychange', this.visibilityChanged);
    this.canvas.removeEventListener('webglcontextlost', this.contextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.contextRestored);
    this.input.dispose();
    this.worker.dispose();
    this.picker.dispose();
    this.timer.dispose();
    this.mirror.dispose();
    this.shadow.dispose();
    this.post.dispose();
    this.sky.dispose();
    this.renderer.dispose();
    this.listeners.clear();
  }
}
