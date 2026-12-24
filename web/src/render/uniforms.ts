import { DataTexture, Matrix4, RGBAIntegerFormat, UnsignedByteType, Vector2, Vector3, Vector4, type IUniform, type Texture } from 'three';

const uniform = <T>(value: T): IUniform<T> => ({ value });
const texture = (): IUniform<Texture | null> => ({ value: null });

/**
 * Stands in for the state texture while there is no city. three.js replaces a missing texture by a float one, and
 * WebGL refuses to draw when that meets an integer sampler.
 */
export const NO_STATE = new DataTexture(new Uint8Array(4), 1, 1, RGBAIntegerFormat, UnsignedByteType);
NO_STATE.internalFormat = 'RGBA8UI';
NO_STATE.needsUpdate = true;

/**
 * Where the main light comes from. The sun has set behind the city, as seen from the default camera, but light from there
 * would leave every wall in view in the shade. So the afterglow comes from beside the camera, as a photographer would have it.
 */
export const KEY_DIRECTION = new Vector3(0.80, 0.34, 0.52).normalize();

/** One object per uniform, shared by reference between all materials. Setting it once updates every pass. */
export class Uniforms {
  // City state
  readonly uState = uniform<Texture>(NO_STATE);
  readonly uReveal = texture();
  readonly uFilesPerRow = uniform(1);
  readonly uSnapshots = uniform(1);
  readonly uTime = uniform(0);
  readonly uSmoke = uniform(0);
  readonly uClock = uniform(0);
  // View
  readonly uPixelAngle = uniform(0.001);
  readonly uResolution = uniform(new Vector2(1, 1));
  readonly uInverseView = uniform(new Matrix4());
  readonly uTanHalfFov = uniform(new Vector2());
  /** How far the middle of the picture is beside the line of sight, at distance 1. */
  readonly uLensShift = uniform(0);
  /** Distances of the camera's clipping planes, to turn depth back into metres. */
  readonly uNearFar = uniform(new Vector2(1, 1000));
  /** -1 while the reflection in the water is drawn. */
  readonly uFlip = uniform(1);
  // Air and light
  readonly uKeyDir = uniform(KEY_DIRECTION);
  readonly uFogDensity = uniform(0.00008);
  readonly uFogFalloff = uniform(0.01);
  readonly uShadowMap = texture();
  readonly uShadowMatrix = uniform(new Matrix4());
  readonly uShadows = uniform(0);
  readonly uLampMap = texture();
  readonly uFireMap = texture();
  readonly uMapRect = uniform(new Vector4(0, 0, 1, 1));
  readonly uMirror = texture();
  readonly uMirrored = uniform(0);
  // Interaction
  readonly uFocus = uniform(0);
  readonly uGlass = uniform(0);
  readonly uHover = uniform(-1);
  readonly uInteriors = uniform(1);
  /** 0 = streets without grit, for machines that draw on the processor. */
  readonly uGrain = uniform(1);
}

export type UniformName = keyof Uniforms;
export type SharedUniforms = Uniforms & Record<string, IUniform>;
