import { Mesh, NoBlending, type RawShaderMaterial } from 'three';
import { createMaterial } from './material';
import { Order } from './order';
import { screenTriangle } from './post';
import screenVertex from './shaders/screen.vert.glsl?raw';
import skyFragment from './shaders/sky.frag.glsl?raw';
import type { Uniforms } from './uniforms';

/** Dusk, the first stars, thin cloud and distant hills behind everything, drawn only where nothing else is. */
export class Sky {
  readonly mesh: Mesh;

  constructor(uniforms: Uniforms) {
    const material = createMaterial(uniforms, { vertex: screenVertex, fragment: skyFragment, transparent: true, blending: NoBlending, depthWrite: false });
    this.mesh = new Mesh(screenTriangle(), material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = Order.Sky;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as RawShaderMaterial).dispose();
  }
}
