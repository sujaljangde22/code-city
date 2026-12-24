#include <common>
uniform sampler2D uSource;
uniform vec2 uTexel;
in vec2 vUv;
layout(location = 0) out vec4 outColor;

vec3 at(float x, float y) { return texture(uSource, vUv + vec2(x, y) * uTexel).rgb; }

#ifdef UPSAMPLE
/** 3 x 3 tent. */
void main() {
  vec3 c = at(0.0, 0.0) * 4.0;
  c += (at(-1.0, 0.0) + at(1.0, 0.0) + at(0.0, -1.0) + at(0.0, 1.0)) * 2.0;
  c += at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0);
  outColor = vec4(c / 16.0, 1.0);
}
#else
#ifdef FIRST
/** Soft knee, then weights that stop one tiny bright lamp from flickering across a whole bloom texel. */
vec3 bright(vec3 c) {
  float l = max(c.r, max(c.g, c.b));
  float knee = clamp(l - 0.45, 0.0, 0.9);
  c *= max(l - 0.9, knee * knee / 1.8) / max(l, 1e-4);
  return min(c, vec3(24.0));
}
vec4 weigh(vec3 c) { c = bright(c); return vec4(c, 1.0) / (1.0 + luminance(c)); }
#else
vec4 weigh(vec3 c) { return vec4(c, 1.0); }
#endif
/** 13 taps in five overlapping boxes (Jimenez, 2014): no pulsing when small lights move. */
void main() {
  vec4 inner = weigh((at(-1.0, -1.0) + at(1.0, -1.0) + at(-1.0, 1.0) + at(1.0, 1.0)) * 0.25);
  vec3 c = at(0.0, 0.0), n = at(0.0, 2.0), s = at(0.0, -2.0), e = at(2.0, 0.0), w = at(-2.0, 0.0);
  vec4 sum = inner * 0.5;
  sum += weigh((at(-2.0, 2.0) + n + w + c) * 0.25) * 0.125;
  sum += weigh((at(2.0, 2.0) + n + e + c) * 0.25) * 0.125;
  sum += weigh((at(-2.0, -2.0) + s + w + c) * 0.25) * 0.125;
  sum += weigh((at(2.0, -2.0) + s + e + c) * 0.25) * 0.125;
  outColor = vec4(sum.rgb / sum.a, 1.0);
}
#endif
