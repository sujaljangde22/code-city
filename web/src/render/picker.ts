import { NearestFilter, Scene, WebGLRenderTarget, type Mesh, type PerspectiveCamera, type WebGLRenderer } from 'three';

export type PickResult = (file: number | null) => void;

/**
 * Finds the building under a pixel by drawing ids into a 1 x 1 target with the same vertex shader as the city.
 *
 * The pixel is copied into a buffer on the GPU's own time and fetched once a fence says it is ready, so reading it
 * never waits. One request is in flight at a time; asking again replaces the one still waiting to be drawn.
 */
export class Picker {
  private readonly target = new WebGLRenderTarget(1, 1, { minFilter: NearestFilter, magFilter: NearestFilter });
  private readonly scene = new Scene();
  private readonly pixel = new Uint8Array(4);
  private readonly gl: WebGL2RenderingContext;
  private buffer: WebGLBuffer | null = null;
  private fence: WebGLSync | null = null;
  private asked = false;
  private x = 0;
  private y = 0;
  private waiting: PickResult | null = null;
  private inFlight: PickResult | null = null;

  constructor(private readonly renderer: WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.scene.matrixWorldAutoUpdate = false;
  }

  setMeshes(meshes: readonly Mesh[]): void {
    this.scene.clear();
    for (const mesh of meshes) this.scene.add(mesh);
  }

  /** CSS pixels relative to the canvas. */
  request(x: number, y: number, done: PickResult): void {
    this.x = x;
    this.y = y;
    this.waiting = done;
    this.asked = true;
  }

  get busy(): boolean {
    return this.asked || this.fence !== null;
  }

  /** Call once per frame. `width` and `height` are the canvas size in CSS pixels. */
  update(camera: PerspectiveCamera, width: number, height: number): void {
    this.collect();
    if (this.asked && this.fence === null) this.draw(camera, width, height);
  }

  private draw(camera: PerspectiveCamera, width: number, height: number): void {
    const { gl, renderer } = this;
    this.asked = false;
    this.inFlight = this.waiting;
    camera.setViewOffset(width, height, Math.floor(this.x), Math.floor(this.y), 1, 1);
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, camera);
    camera.clearViewOffset();
    this.buffer ??= gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    // New storage every time: nothing can still be reading the old one.
    gl.bufferData(gl.PIXEL_PACK_BUFFER, 4, gl.STREAM_READ);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  private collect(): void {
    const { gl } = this;
    if (!this.fence) return;
    const status = gl.clientWaitSync(this.fence, 0, 0);
    if (status === gl.TIMEOUT_EXPIRED) return;
    const done = this.inFlight;
    this.inFlight = null;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.buffer);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.pixel);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteSync(this.fence);
    this.fence = null;
    if (status === gl.WAIT_FAILED) return;
    const id = this.pixel[0] | (this.pixel[1] << 8) | (this.pixel[2] << 16);
    done?.(id === 0 ? null : id - 1);
  }

  /** After a lost context the GPU objects are gone and must not be touched. */
  reset(): void {
    this.buffer = null;
    this.fence = null;
    this.inFlight = null;
    this.asked = false;
  }

  dispose(): void {
    if (this.fence) this.gl.deleteSync(this.fence);
    if (this.buffer) this.gl.deleteBuffer(this.buffer);
    this.reset();
    this.waiting = null;
    this.target.dispose();
  }
}
