import {
  AdditiveBlending, BufferGeometry, Camera, DepthTexture, Float32BufferAttribute, HalfFloatType, LinearFilter, Mesh, NoBlending, RedFormat, RGBAFormat,
  Scene, UnsignedIntType, Vector2, WebGLRenderTarget, type RawShaderMaterial, type Texture, type WebGLRenderer,
} from 'three';
import { createMaterial } from './material';
import aoFragment from './shaders/ao.frag.glsl?raw';
import bloomFragment from './shaders/bloom.frag.glsl?raw';
import compositeFragment from './shaders/composite.frag.glsl?raw';
import screenVertex from './shaders/screen.vert.glsl?raw';
import type { Uniforms } from './uniforms';

const BLOOM_LEVELS = 6;
const BLOOM_STRENGTH = 0.04;
/** How dark the shade in corners and between towers gets; 1 is what the depth of the picture suggests. */
const SHADE_STRENGTH = 1.4;

/** A triangle that covers the screen; the vertex shader builds it from gl_VertexID. */
export function screenTriangle(): BufferGeometry {
  return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(new Float32Array(9), 3));
}

/** The HDR frame, the shade in its corners, its bloom, and the final trip to the screen. */
export class Post {
  readonly target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, format: RGBAFormat, samples: 4 });
  /** How much of the sky the surroundings leave free, at half the size of the frame. */
  private readonly shade = new WebGLRenderTarget(1, 1, { format: RedFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false });
  private readonly bloom: WebGLRenderTarget[] = [];
  private readonly scene = new Scene();
  private readonly camera = new Camera();
  private readonly triangle: Mesh;
  private readonly first: RawShaderMaterial;
  private readonly down: RawShaderMaterial;
  private readonly up: RawShaderMaterial;
  private readonly ao: RawShaderMaterial;
  private readonly composite: RawShaderMaterial;
  private bloomScale = 0.5;

  constructor(uniforms: Uniforms) {
    const flat = { vertex: screenVertex, depthTest: false, depthWrite: false } as const;
    const source = { uSource: { value: null }, uTexel: { value: new Vector2() } };
    this.first = createMaterial(uniforms, { ...flat, fragment: bloomFragment, uniforms: source, defines: { FIRST: 1 }, blending: NoBlending });
    this.down = createMaterial(uniforms, { ...flat, fragment: bloomFragment, uniforms: source, blending: NoBlending });
    this.up = createMaterial(uniforms, { ...flat, fragment: bloomFragment, uniforms: source, defines: { UPSAMPLE: 1 }, blending: AdditiveBlending, transparent: true });
    const depth = { uDepth: { value: null } };
    this.ao = createMaterial(uniforms, { ...flat, fragment: aoFragment, uniforms: depth, blending: NoBlending });
    this.composite = createMaterial(uniforms, {
      ...flat, fragment: compositeFragment, blending: NoBlending,
      uniforms: {
        ...depth, uScene: { value: null }, uBloom: { value: null }, uBloomStrength: { value: BLOOM_STRENGTH }, uExposure: { value: 1 },
        uShade: { value: this.shade.texture }, uShadeStrength: { value: 0 },
      },
    });
    this.triangle = new Mesh(screenTriangle(), this.first);
    this.triangle.frustumCulled = false;
    this.scene.add(this.triangle);
    this.scene.matrixWorldAutoUpdate = false;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      this.bloom.push(new WebGLRenderTarget(1, 1, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false }));
    }
  }

  configure(options: { width: number; height: number; samples: number; bloomScale: number; shade: boolean }): void {
    const { width, height, samples, shade } = options;
    const { target, composite } = this;
    if (target.samples !== samples || (target.depthTexture !== null) !== shade) {
      target.dispose();
      target.samples = samples;
      target.depthTexture?.dispose();
      // Copying the depth out of a frame with several samples costs time, so only a frame that needs it has this.
      target.depthTexture = shade ? new DepthTexture(width, height, UnsignedIntType) : null;
    }
    composite.uniforms.uDepth.value = target.depthTexture;
    composite.uniforms.uShadeStrength.value = shade ? SHADE_STRENGTH : 0;
    this.bloomScale = options.bloomScale;
    target.setSize(width, height);
    this.shade.setSize(shade ? Math.ceil(width / 2) : 1, shade ? Math.ceil(height / 2) : 1);
    this.bloom.forEach((target, i) => {
      const scale = this.bloomScale / 2 ** i;
      target.setSize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    });
  }

  get swatches(): Mesh[] {
    return this.materials.map((material) => new Mesh(this.triangle.geometry, material));
  }

  private get materials(): RawShaderMaterial[] {
    return [this.first, this.down, this.up, this.ao, this.composite];
  }

  set exposure(value: number) {
    this.composite.uniforms.uExposure.value = value;
  }

  render(renderer: WebGLRenderer): void {
    renderer.autoClear = false;
    if (this.bloomScale > 0) this.renderBloom(renderer);
    if (this.target.depthTexture) this.draw(renderer, this.ao, this.shade);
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
    for (const target of [this.target, this.shade, ...this.bloom]) target.dispose();
    this.triangle.geometry.dispose();
    for (const material of this.materials) material.dispose();
  }
}
