import {
  BoxGeometry, BufferGeometry, CustomBlending, Float32BufferAttribute, InstancedInterleavedBuffer, Mesh, OneFactor, type RawShaderMaterial, type Vector3,
} from 'three';
import { blocksOf } from '../layout/blocks';
import { LAMP_STRIDE } from '../layout/furniture';
import type { CityLayout } from '../layout/treemap';
import { blockGeometries, quadsOf, type Fields } from './instances';
import { createMaterial } from './material';
import { Order } from './order';
import fragment from './shaders/lamp.frag.glsl?raw';
import vertex from './shaders/lamp.vert.glsl?raw';
import mapFragment from './shaders/lampmap.frag.glsl?raw';
import mapVertex from './shaders/map.vert.glsl?raw';
import type { Uniforms } from './uniforms';

const FIELDS: Fields = [['aLamp', 0, 3], ['aReach', 3, 1], ['aAngle', 4, 1]];
const POST_HEIGHT = 7.4;
const ARM = 1.9;
/** Beyond this distance in metres a post is much thinner than a pixel. */
const POSTS_WITHIN = 320;
const CORNERS = Float32Array.of(-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0);
export const QUAD = Float32Array.of(-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, 1, 1, 0, -1, 1, 0);

/** Street lamps: posts near the camera, a glow at any distance, and the pools of light they are baked into. */
export class Lamps {
  readonly posts: Mesh[];
  readonly glows: Mesh;
  /** Drawn once into the lamp map. */
  readonly pools: Mesh;

  constructor(lamps: Float32Array, layout: CityLayout, uniforms: Uniforms) {
    const count = lamps.length / LAMP_STRIDE;
    const blocks = blocksOf(count, (i, out) => out.set([lamps[i * LAMP_STRIDE], lamps[i * LAMP_STRIDE + 1], ARM, ARM]), layout.width, layout.depth);
    const sorted = new Float32Array(lamps.length);
    blocks.order.forEach((lamp, slot) => sorted.set(lamps.subarray(lamp * LAMP_STRIDE, (lamp + 1) * LAMP_STRIDE), slot * LAMP_STRIDE));
    const buffer = new InstancedInterleavedBuffer(sorted, LAMP_STRIDE);
    const shape = (position: Float32Array): BufferGeometry => new BufferGeometry().setAttribute('position', new Float32BufferAttribute(position, 3));
    const quads = quadsOf(CORNERS, sorted, LAMP_STRIDE, FIELDS);
    const add = { blending: CustomBlending, blendSrc: OneFactor, blendDst: OneFactor, depthWrite: false, transparent: true } as const;
    const post = createMaterial(uniforms, { vertex, fragment });
    this.posts = blockGeometries(shape(postTriangles()), buffer, FIELDS, blocks, () => POST_HEIGHT).map((geometry) => this.mesh(geometry, post, 0));
    for (const mesh of this.posts) mesh.frustumCulled = true;
    this.glows = this.mesh(quads, createMaterial(uniforms, { vertex, fragment, defines: { GLOW: 1 }, ...add }), Order.Lamps);
    this.pools = this.mesh(quads, createMaterial(uniforms, { vertex: mapVertex, fragment: mapFragment, ...add, depthTest: false }), 0);
  }

  /** Draw only the posts near enough to be seen. */
  approach(eye: Vector3): void {
    for (const mesh of this.posts) {
      const { center, radius } = mesh.geometry.boundingSphere!;
      mesh.visible = center.distanceTo(eye) - radius < POSTS_WITHIN;
    }
  }

  private mesh(geometry: BufferGeometry, material: RawShaderMaterial, order: number): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = order;
    return mesh;
  }

  dispose(): void {
    for (const mesh of [...this.posts, this.glows, this.pools]) {
      mesh.geometry.dispose();
      (mesh.material as RawShaderMaterial).dispose();
    }
  }
}

function postTriangles(): Float32Array {
  const parts = [
    new BoxGeometry(0.16, POST_HEIGHT, 0.16).translate(0, POST_HEIGHT / 2, 0),
    new BoxGeometry(1.7, 0.1, 0.1).translate(0.8, POST_HEIGHT, 0),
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
