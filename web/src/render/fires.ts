import {
  AddEquation, CustomBlending, DataTexture, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, IntType, MaxEquation, Mesh, NearestFilter,
  OneFactor, OneMinusSrcAlphaFactor, RedFormat, UnsignedByteType, type RawShaderMaterial,
} from 'three';
import type { BuiltCity } from '../data/cityWorker';
import type { City } from '../types';
import { QUAD } from './lamps';
import { createMaterial } from './material';
import { Order } from './order';
import fireFragment from './shaders/fire.frag.glsl?raw';
import fireVertex from './shaders/fire.vert.glsl?raw';
import mapFragment from './shaders/firemap.frag.glsl?raw';
import mapVertex from './shaders/firemap.vert.glsl?raw';
import smokeFragment from './shaders/smoke.frag.glsl?raw';
import smokeVertex from './shaders/smoke.vert.glsl?raw';
import type { Uniforms } from './uniforms';

const FLAMES = 34;
const EMBERS = 9;
const PUFFS = 26; // also in smoke.vert.glsl

/**
 * Fire where many bugs were fixed, smoke where the next fix is predicted. Particles have no state: each one's
 * place follows from the clock and a seed in the vertex shader, so there is nothing to simulate or upload.
 */
export class Fires {
  readonly meshes: Mesh[] = [];
  /** One quad per fire for the map of firelight on the ground. */
  readonly glow: Mesh | null = null;
  private readonly flames: DataTexture;

  constructor(city: City, built: BuiltCity, uniforms: Uniforms) {
    const { fires, smokes, layout, ledges } = built;
    const S = city.snapshotCount;
    this.flames = new DataTexture(fires.intensity, S, fires.intensity.length / S, RedFormat, UnsignedByteType);
    this.flames.minFilter = this.flames.magFilter = NearestFilter;
    this.flames.unpackAlignment = 1;
    this.flames.needsUpdate = true;

    const instanced = (files: Uint32Array, base: Float32BufferAttribute): InstancedBufferGeometry => {
      const geometry = new InstancedBufferGeometry();
      geometry.setAttribute('position', base);
      const rects = new Float32Array(files.length * 4);
      const steps = new Float32Array(files.length * 2);
      const ids = new Int32Array(files.length * 3);
      files.forEach((file, i) => {
        rects.set(layout.buildings.subarray(file * 4, file * 4 + 4), i * 4);
        steps.set(ledges.subarray(file * 2, file * 2 + 2), i * 2);
        ids.set([i, file, city.files.district[file]], i * 3);
      });
      geometry.setAttribute('aRect', new InstancedBufferAttribute(rects, 4));
      geometry.setAttribute('aLedges', new InstancedBufferAttribute(steps, 2));
      const idAttribute = new InstancedBufferAttribute(ids, 3);
      idAttribute.gpuType = IntType;
      geometry.setAttribute('aFire', idAttribute);
      geometry.instanceCount = files.length;
      return geometry;
    };

    if (fires.files.length > 0) {
      const own = { uFlames: { value: this.flames } };
      const add = { blending: CustomBlending, blendSrc: OneFactor, blendDst: OneFactor, depthWrite: false, transparent: true } as const;
      const flames = instanced(fires.files, particles(FLAMES, EMBERS));
      this.meshes.push(this.mesh(flames, createMaterial(uniforms, { vertex: fireVertex, fragment: fireFragment, uniforms: own, ...add }), Order.Fire));
      const quads = instanced(fires.files, new Float32BufferAttribute(QUAD, 3));
      // Light adds up; the height it comes from is that of the highest fire around.
      const splat = createMaterial(uniforms, { vertex: mapVertex, fragment: mapFragment, uniforms: own, ...add, blendEquation: AddEquation, blendEquationAlpha: MaxEquation, depthTest: false });
      this.glow = this.mesh(quads, splat, 0);
    }
    if (smokes.files.length > 0) {
      const puffs = instanced(smokes.files, particles(PUFFS, 0));
      puffs.setAttribute('aStrength', new InstancedBufferAttribute(smokes.strength, 1));
      this.meshes.push(this.mesh(puffs, createMaterial(uniforms, {
        vertex: smokeVertex, fragment: smokeFragment, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, depthWrite: false, transparent: true,
      }), Order.Smoke));
    }
  }

  private mesh(geometry: InstancedBufferGeometry, material: RawShaderMaterial, order: number): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = order;
    return mesh;
  }

  dispose(): void {
    this.flames.dispose();
    for (const mesh of this.glow ? [...this.meshes, this.glow] : this.meshes) {
      mesh.geometry.dispose();
      (mesh.material as RawShaderMaterial).dispose();
    }
  }
}

/** Quads that know their particle's index and kind. */
function particles(first: number, second: number): Float32BufferAttribute {
  const out = new Float32Array((first + second) * 6 * 4);
  for (let p = 0; p < first + second; p++) {
    for (let v = 0; v < 6; v++) out.set([QUAD[v * 3], QUAD[v * 3 + 1], p, p < first ? 0 : 1], (p * 6 + v) * 4);
  }
  return new Float32BufferAttribute(out, 4);
}
