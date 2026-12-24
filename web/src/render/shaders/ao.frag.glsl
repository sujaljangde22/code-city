#include <common>
#include <depth>
uniform vec2 uTanHalfFov;
uniform vec2 uResolution;
in vec2 vUv;
layout(location = 0) out vec4 outColor;

const int TAPS = 9;
const float GOLDEN_ANGLE = 2.39996;
const float TOO_FAR = 9000.0;  // metres: the sky

/** Where a pixel lies as seen from the camera, in metres. */
vec3 placeAt(vec2 uv) {
  uv = (floor(uv * uResolution) + 0.5) / uResolution;
  float z = metresAway(uv);
  return vec3((uv * 2.0 - 1.0) * uTanHalfFov * z, -z);
}
/** How the surface goes on from `p` in one direction, taken from the side where it does not break off. */
vec3 slopeAt(vec3 p, vec2 uv, vec2 texel) {
  vec3 after = placeAt(uv + texel) - p, before = p - placeAt(uv - texel);
  return abs(after.z) < abs(before.z) ? after : before;
}

/**
 * How much of the sky the surroundings leave free. It is asked in two sizes: a few metres for corners and ledges, and
 * tens of metres for streets between towers.
 */
void main() {
  // The picture is twice as large: aim at one of its pixels and not at the corner between four.
  vec2 here = (floor(vUv * uResolution - 0.25) + 0.5) / uResolution;
  vec3 p = placeAt(here);
  if (-p.z > TOO_FAR) { outColor = vec4(1.0); return; }
  vec2 texel = 1.0 / uResolution;
  vec3 n = normalize(cross(slopeAt(p, here, vec2(texel.x, 0.0)), slopeAt(p, here, vec2(0.0, texel.y))));
  // At a glancing angle a pixel covers many metres, and its slope is guesswork.
  float facing = smoothstep(0.02, 0.10, dot(n, -normalize(p)));
  float perMetre = 0.5 / (uTanHalfFov.y * -p.z);  // screen heights
  float turn = unit(cellHash(5u, ivec2(gl_FragCoord.xy) & 3)) * 2.0 * PI;  // composite.frag.glsl averages the 4 x 4 turns
  float hidden = 0.0;
  for (int size = 0; size < 2; size++) {
    float reach = clamp((size == 0 ? 7.0 : 34.0) * perMetre, 3.0 * texel.y, 0.16);
    float metres = reach / perMetre;
    float sum = 0.0;
    for (int i = 0; i < TAPS; i++) {
      float angle = turn + float(i) * GOLDEN_ANGLE, r = sqrt((float(i) + 0.6) / float(TAPS));
      vec3 to = placeAt(here + vec2(cos(angle) * uResolution.y / uResolution.x, sin(angle)) * r * reach) - p;
      float d = length(to);
      sum += max(0.0, dot(n, to) / max(d, 0.01) - 0.10) * smoothstep(metres * 2.2, metres * 0.6, d);
    }
    hidden += sum / float(TAPS) * (size == 0 ? 1.5 : 1.7);
  }
  outColor = vec4(vec3(clamp(1.0 - hidden * facing, 0.0, 1.0)), 1.0);
}
