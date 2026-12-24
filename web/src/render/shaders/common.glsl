const float FLOOR_HEIGHT = 3.2;
const float PARAPET = 0.8;
const float PI = 3.14159265;

uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
float unit(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }
float hash1(uint a) { return unit(pcg(a)); }
float hash2(uint a, uint b) { return unit(pcg(a ^ pcg(b))); }
uint cellHash(uint seed, ivec2 cell) { return pcg(uint(cell.x) + pcg(uint(cell.y) + pcg(seed))); }

float valueNoise(vec2 p) {
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = unit(cellHash(7u, i)), b = unit(cellHash(7u, i + ivec2(1, 0)));
  float c = unit(cellHash(7u, i + ivec2(0, 1))), d = unit(cellHash(7u, i + ivec2(1, 1)));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float sum = 0.0, amp = 0.5;
  for (int i = 0; i < 4; i++) {
    sum += amp * valueNoise(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3;
    amp *= 0.5;
  }
  return sum;
}

/** Coverage of the interval [a, b], repeated with period 1, under a box filter of width w. Exact, so it never shimmers. */
float stripes(float x, float a, float b, float w) {
  w = max(w, 1e-4);
  vec2 e = x + vec2(-0.5, 0.5) * w;
  vec2 area = floor(e) * (b - a) + clamp(fract(e) - a, 0.0, b - a);
  return (area.y - area.x) / w;
}
float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
/** What has nothing to do with the selected file steps back into the dark. */
vec3 receded(vec3 color, float amount) { return mix(color, color * vec3(0.30, 0.33, 0.37) + vec3(0.0010, 0.0022, 0.0028), amount); }

const float SEA_LEVEL = -3.5;
uniform float uFlip;  // -1 while drawing the reflection in the water
vec3 reflected(vec3 world) { return uFlip < 0.0 ? vec3(world.x, 2.0 * SEA_LEVEL - world.y, world.z) : world; }
