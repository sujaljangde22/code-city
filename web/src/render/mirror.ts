import { HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Scene, WebGLRenderTarget, type Mesh, type PerspectiveCamera, type WebGLRenderer } from 'three';
import type { Uniforms } from './uniforms';

/**
 * The city's reflection in the water, drawn upside down through the same camera, so the water can look it up at
 * its own pixel. Vertex shaders do the flip (`uFlip`); a negative scale tells three.js that triangles now wind the other way.
 */
export class Mirror {
  private readonly target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, generateMipmaps: true });
  private readonly scene = new Scene();
  private meshes: readonly Mesh[] = [];
  private scale = 0;

  constructor(private readonly uniforms: Uniforms) {
    uniforms.uMirror.value = this.target.texture;
    this.scene.matrixWorldAutoUpdate = false;
  }

  configure(width: number, height: number, scale: number): void {
    this.scale = scale;
    this.target.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  }

  setMeshes(meshes: readonly Mesh[]): void {
    this.meshes = meshes;
  }

  /**
   * `inland`: the eye is over the city. What it sees of the sea then lies outwards, and rays reflected there lead further
   * out still, so the water shows only sky and there is nothing to draw.
   */
  render(renderer: WebGLRenderer, camera: PerspectiveCamera, inland: boolean): void {
    const used = this.scale > 0 && !inland;
    this.uniforms.uMirrored.value = used ? 1 : 0;
    if (!used) return;
    const { scene, uniforms } = this;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    uniforms.uFlip.value = -1;
    for (const mesh of this.meshes) {
      mesh.matrixWorld.makeScale(1, -1, 1);
      scene.children.push(mesh);
    }
    renderer.render(scene, camera);
    scene.children.length = 0;
    for (const mesh of this.meshes) mesh.matrixWorld.identity();
    uniforms.uFlip.value = 1;
  }

  dispose(): void {
    this.target.dispose();
  }
}
