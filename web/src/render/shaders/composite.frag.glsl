#include <common>
#include <depth>
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uShade;       // from ao.frag.glsl
uniform vec2 uResolution;
uniform float uShadeStrength;   // 0 = there is neither shade nor depth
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

/** Free sky at this pixel. The mean of 4 x 4 neighbours on the same surface takes out the pattern it was sampled with. */
float freeSky(float brightness) {
  float here = metresAway(vUv);
  // Its own value counts a little: seen almost edge on, like the sea at the horizon, no neighbour is close enough to count.
  float weights = 0.01, sum = texture(uShade, vUv).r * weights;
  for (int y = 0; y < 4; y++) {
    for (int x = 0; x < 4; x++) {
      vec2 uv = vUv + (vec2(x, y) - 1.5) * 2.0 / uResolution;
      float weight = exp(-abs(metresAway(uv) - here) / (here * 0.004 + 0.3));
      sum += texture(uShade, uv).r * weight;
      weights += weight;
    }
  }
  float free = pow(clamp(sum / weights, 0.0, 1.0), uShadeStrength);
  // What shines by itself is not in the shade, and far away the haze lies in front of it.
  free = mix(free, 1.0, smoothstep(0.35, 1.4, brightness) * 0.85);
  return mix(free, 1.0, smoothstep(1500.0, 7000.0, here));
}

void main() {
  vec3 color = texture(uScene, vUv).rgb;
  if (uShadeStrength > 0.0) {
    float free = freeSky(luminance(color));
    color *= mix(vec3(free), vec3(1.0), (1.0 - free) * vec3(0.05, 0.10, 0.17));  // shade is a little blue
  }
  color += texture(uBloom, vUv).rgb * uBloomStrength;
  vec2 q = vUv - 0.5;
  color *= uExposure * (1.0 - 0.5 * dot(q, q));
  color = filmic(color);
  color = mix(color * 12.92, 1.055 * pow(max(color, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color));
  // A last touch of contrast and colour, as a photographer would add.
  color = mix(color, color * color * (3.0 - 2.0 * color), 0.22);
  color = mix(vec3(luminance(color)), color, 1.10);
  // Triangular noise of one 8-bit step: the soft gradients of an evening sky would band without it.
  uint h = cellHash(uint(fract(uClock) * 997.0), ivec2(gl_FragCoord.xy));
  color += (unit(h) + unit(pcg(h)) - 1.0) / 255.0;
  outColor = vec4(color, 1.0);
}
