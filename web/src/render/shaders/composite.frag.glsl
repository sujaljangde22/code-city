#include <common>
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform float uBloomStrength;
uniform float uExposure;
uniform float uClock;
in vec2 vUv;
layout(location = 0) out vec4 outColor;

/** ACES filmic curve with its colour-space round trip (fit by Stephen Hill), so hot lamps burn to white. */
vec3 filmic(vec3 c) {
  const mat3 toAces = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 toScreen = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  c = toAces * c;
  c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
  return clamp(toScreen * c, 0.0, 1.0);
}

void main() {
  vec3 color = texture(uScene, vUv).rgb + texture(uBloom, vUv).rgb * uBloomStrength;
  vec2 q = vUv - 0.5;
  color *= uExposure * (1.0 - 0.55 * dot(q, q));
  color = filmic(color);
  color = mix(color * 12.92, 1.055 * pow(max(color, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color));
  // Triangular noise of one 8-bit step: the dark gradients of a night sky would band without it.
  uint h = cellHash(uint(fract(uClock) * 997.0), ivec2(gl_FragCoord.xy));
  color += (unit(h) + unit(pcg(h)) - 1.0) / 255.0;
  outColor = vec4(color, 1.0);
}
