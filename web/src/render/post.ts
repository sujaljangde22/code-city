import {
  AdditiveBlending, BufferGeometry, Camera, Float32BufferAttribute, HalfFloatType, LinearFilter, Mesh, NoBlending, RGBAFormat, Scene, Vector2,
  WebGLRenderTarget, type RawShaderMaterial, type Texture, type WebGLRenderer,
} from 'three';
import { createMaterial } from './material';
import bloomFragment from './shaders/bloom.frag.glsl?raw';
import compositeFragment from './shaders/composite.frag.glsl?raw';
import screenVertex from './shaders/screen.vert.glsl?raw';
import type { Uniforms } from './uniforms';

const BLOOM_LEVELS = 6;
const BLOOM_STRENGTH = 0.05;

/** A triangle that covers the screen; the vertex shader builds it from gl_VertexID. */
export function screenTriangle(): BufferGeometry {
  return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(new Float32Array(9), 3));
}

/** The HDR frame, its bloom, and the final trip to the screen. */
export class Post {
  readonly target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, format: RGBAFormat, samples: 4 });
  private readonly bloom: WebGLRenderTarget[] = [];
  private readonly scene = new Scene();
  private readonly camera = new Camera();
  private readonly triangle: Mesh;
  private readonly first: RawShaderMaterial;
  private readonly down: RawShaderMaterial;
  private readonly up: RawShaderMaterial;
  private readonly composite: RawShaderMaterial;
  private bloomScale = 0.5;

  constructor(uniforms: Uniforms) {
    const flat = { vertex: screenVertex, depthTest: false, depthWrite: false } as const;
    const source = { uSource: { value: null }, uTexel: { value: new Vector2() } };
    this.first = createMaterial(uniforms, { ...flat, fragment: bloomFragment, uniforms: source, defines: { FIRST: 1 }, blending: NoBlending });
    this.down = createMaterial(uniforms, { ...flat, fragment: bloomFragment, uniforms: source, blending: NoBlending });
    this.up = createMaterial(uniforms, { ...flat, fragment: bloomFragment, uniforms: source, defines: { UPSAMPLE: 1 }, blending: AdditiveBlending, transparent: true });
    this.composite = createMaterial(uniforms, {
      ...flat, fragment: compositeFragment, blending: NoBlending,
      uniforms: { uScene: { value: null }, uBloom: { value: null }, uBloomStrength: { value: BLOOM_STRENGTH }, uExposure: { value: 1.35 } },
    });
    this.triangle = new Mesh(screenTriangle(), this.first);
    this.triangle.frustumCulled = false;
    this.scene.add(this.triangle);
    this.scene.matrixWorldAutoUpdate = false;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      this.bloom.push(new WebGLRenderTarget(1, 1, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false }));
    }
  }

  configure(options: { width: number; height: number; samples: number; bloomScale: number }): void {
    const { width, height, samples } = options;
    if (this.target.samples !== samples) {
      this.target.samples = samples;
      this.target.dispose();
    }
    this.bloomScale = options.bloomScale;
    this.target.setSize(width, height);
    this.bloom.forEach((target, i) => {
      const scale = this.bloomScale / 2 ** i;
      target.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    });
  }

  get swatches(): Mesh[] {
    return [this.first, this.down, this.up, this.composite].map((material) => new Mesh(this.triangle.geometry, material));
  }

  set exposure(value: number) {
    this.composite.uniforms.uExposure.value = value;
  }

  render(renderer: WebGLRenderer): void {
    renderer.autoClear = false;
    if (this.bloomScale > 0) this.renderBloom(renderer);
    const { uScene, uBloom, uBloomStrength } = this.composite.uniforms;
    uBloomStrength.value = this.bloomScale > 0 ? BLOOM_STRENGTH : 0;
    uScene.value = this.target.texture;
    uBloom.value = this.bloom[0].texture;
    this.draw(renderer, this.composite, null);
  }

  private renderBloom(renderer: WebGLRenderer): void {
    let source = this.target;
    this.bloom.forEach((target, i) => {
      this.pass(renderer, i === 0 ? this.first : this.down, source, target);
      source = target;
    });
    for (let i = this.bloom.length - 1; i > 0; i--) this.pass(renderer, this.up, this.bloom[i], this.bloom[i - 1]);
  }

  private pass(renderer: WebGLRenderer, material: RawShaderMaterial, from: WebGLRenderTarget, to: WebGLRenderTarget): void {
    material.uniforms.uSource.value = from.texture as Texture;
    (material.uniforms.uTexel.value as Vector2).set(1 / from.width, 1 / from.height);
    this.draw(renderer, material, to);
  }

  private draw(renderer: WebGLRenderer, material: RawShaderMaterial, to: WebGLRenderTarget | null): void {
    this.triangle.material = material;
    renderer.setRenderTarget(to);
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.target.dispose();
    for (const target of this.bloom) target.dispose();
    this.triangle.geometry.dispose();
    for (const material of [this.first, this.down, this.up, this.composite]) material.dispose();
  }
}
