import { Camera, HalfFloatType, LinearFilter, Scene, WebGLRenderTarget, type Mesh, type WebGLRenderer } from 'three';

/** A map of light on the ground, drawn from straight above by splatting one quad per light. */
export class TopDownMap {
  private readonly target: WebGLRenderTarget;
  private readonly scene = new Scene();
  private readonly camera = new Camera();

  constructor(width: number, height: number) {
    this.target = new WebGLRenderTarget(width, height, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
    this.scene.matrixWorldAutoUpdate = false;
  }

  get texture() {
    return this.target.texture;
  }

  setMesh(mesh: Mesh | null): void {
    this.scene.clear();
    if (mesh) this.scene.add(mesh);
  }

  render(renderer: WebGLRenderer): void {
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.target.dispose();
  }
}
