import { GLSL3, RawShaderMaterial, type IUniform, type ShaderMaterialParameters } from 'three';
import { glsl } from './shaders';
import type { Uniforms } from './uniforms';

interface Sources extends Omit<ShaderMaterialParameters, 'vertexShader' | 'fragmentShader' | 'uniforms' | 'glslVersion'> {
  vertex: string;
  fragment: string;
  uniforms?: Record<string, IUniform>;
}

/** A material whose uniforms are the shared objects themselves, so one assignment reaches every pass. */
export function createMaterial(shared: Uniforms, { vertex, fragment, uniforms, ...rest }: Sources): RawShaderMaterial {
  return new RawShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: glsl(vertex),
    fragmentShader: glsl(fragment),
    uniforms: { ...shared, ...uniforms },
    ...rest,
  });
}
