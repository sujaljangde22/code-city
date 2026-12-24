import {
  DepthTexture, LessEqualCompare, LinearFilter, Matrix4, NearestFilter, OrthographicCamera, Scene, UnsignedIntType, Vector3, WebGLRenderTarget,
  type Mesh, type WebGLRenderer,
} from 'three';
import { MOON_DIRECTION, type Uniforms } from './uniforms';

/** Moon shadows of the whole city in one map. The moon never moves, so it is redrawn only while buildings do. */
export class Shadow {
  private target: WebGLRenderTarget | null = null;
  /** Its position tells from which side the moon shines. */
  readonly camera = new OrthographicCamera();
  private readonly scene = new Scene();
  private readonly bias = new Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

  constructor(private readonly uniforms: Uniforms) {
    this.scene.matrixWorldAutoUpdate = false;
  }

  setSize(size: number): void {
    if ((this.target?.width ?? 0) === size) return;
    this.target?.dispose();
    this.target?.depthTexture?.dispose();
    this.target = null;
    this.uniforms.uShadows.value = size > 0 ? 1 : 0;
    // Without a map three.js binds an empty depth texture of its own. One of ours that was never drawn would not do:
    // it has no storage, and a shadow sampler that meets a colour texture makes WebGL refuse the whole draw call.
    this.uniforms.uShadowMap.value = null;
    if (size === 0) return;
    const depth = new DepthTexture(size, size, UnsignedIntType);
    depth.compareFunction = LessEqualCompare;
    depth.minFilter = depth.magFilter = LinearFilter;
    this.target = new WebGLRenderTarget(size, size, { depthTexture: depth, minFilter: NearestFilter, magFilter: NearestFilter });
    this.uniforms.uShadowMap.value = depth;
  }

  setCity(meshes: readonly Mesh[], width: number, depth: number, tallest: number): void {
    this.scene.clear();
    if (meshes.length === 0) return;
    for (const mesh of meshes) this.scene.add(mesh);
    const { camera } = this;
    const reach = Math.hypot(width, depth);
    camera.position.copy(MOON_DIRECTION).multiplyScalar(reach + tallest);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    // Fit the city's bounding box as the moon sees it.
    const p = new Vector3();
    const box = { x: 1, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
    for (const x of [-width / 2, width / 2]) for (const z of [-depth / 2, depth / 2]) for (const y of [0, tallest]) {
      p.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
      box.x = Math.max(box.x, Math.abs(p.x));
      box.y0 = Math.min(box.y0, p.y);
      box.y1 = Math.max(box.y1, p.y);
      box.z0 = Math.min(box.z0, p.z);
      box.z1 = Math.max(box.z1, p.z);
    }
    camera.left = -box.x - 2;
    camera.right = box.x + 2;
    camera.bottom = box.y0 - 2;
    camera.top = box.y1 + 2;
    camera.near = -box.z1 - 5;
    camera.far = -box.z0 + 5;
    camera.updateProjectionMatrix();
    this.uniforms.uShadowMatrix.value.copy(this.bias).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
  }

  render(renderer: WebGLRenderer): void {
    if (!this.target) return;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.target?.dispose();
    this.target?.depthTexture?.dispose();
  }
}
