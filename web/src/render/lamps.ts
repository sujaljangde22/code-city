import {
  BoxGeometry, CustomBlending, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, OneFactor, type RawShaderMaterial,
} from 'three';
import { LAMP_STRIDE } from '../layout/furniture';
import { createMaterial } from './material';
import { Order } from './order';
import fragment from './shaders/lamp.frag.glsl?raw';
import vertex from './shaders/lamp.vert.glsl?raw';
import mapFragment from './shaders/lampmap.frag.glsl?raw';
import mapVertex from './shaders/map.vert.glsl?raw';
import type { Uniforms } from './uniforms';

export const QUAD = Float32Array.of(-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0);

/** Street lamps: posts near the camera, a glow at any distance, and the pools of light they are baked into. */
export class Lamps {
  readonly posts: Mesh;
  readonly glows: Mesh;
  /** Drawn once into the lamp map. */
  readonly pools: Mesh;

  constructor(lamps: Float32Array, uniforms: Uniforms) {
    const count = lamps.length / LAMP_STRIDE;
    const at = new Float32Array(count * 3);
    const reach = new Float32Array(count);
    const angle = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      at.set(lamps.subarray(i * LAMP_STRIDE, i * LAMP_STRIDE + 3), i * 3);
      reach[i] = lamps[i * LAMP_STRIDE + 3];
      angle[i] = lamps[i * LAMP_STRIDE + 4];
    }
    const shared = {
      aLamp: new InstancedBufferAttribute(at, 3),
      aAngle: new InstancedBufferAttribute(angle, 1),
      aReach: new InstancedBufferAttribute(reach, 1),
    };
    const instanced = (position: Float32Array, names: (keyof typeof shared)[]): InstancedBufferGeometry => {
      const geometry = new InstancedBufferGeometry();
      geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
      for (const name of names) geometry.setAttribute(name, shared[name]);
      geometry.instanceCount = count;
      return geometry;
    };
    const add = { blending: CustomBlending, blendSrc: OneFactor, blendDst: OneFactor, depthWrite: false, transparent: true } as const;
    this.posts = this.mesh(instanced(postTriangles(), ['aLamp', 'aAngle']), createMaterial(uniforms, { vertex, fragment }), 0);
    this.glows = this.mesh(instanced(QUAD, ['aLamp', 'aAngle']), createMaterial(uniforms, { vertex, fragment, defines: { GLOW: 1 }, ...add }), Order.Lamps);
    this.pools = this.mesh(instanced(QUAD, ['aLamp', 'aReach']), createMaterial(uniforms, { vertex: mapVertex, fragment: mapFragment, ...add, depthTest: false }), 0);
  }

  private mesh(geometry: InstancedBufferGeometry, material: RawShaderMaterial, order: number): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = order;
    return mesh;
  }

  dispose(): void {
    for (const mesh of [this.posts, this.glows, this.pools]) {
      mesh.geometry.dispose();
      (mesh.material as RawShaderMaterial).dispose();
    }
  }
}

function postTriangles(): Float32Array {
  const parts = [
    new BoxGeometry(0.16, 7.4, 0.16).translate(0, 3.7, 0),
    new BoxGeometry(1.7, 0.1, 0.1).translate(0.8, 7.4, 0),
    new BoxGeometry(0.7, 0.12, 0.26).translate(1.5, 7.36, 0),
  ].map((g) => g.toNonIndexed().getAttribute('position').array);
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
