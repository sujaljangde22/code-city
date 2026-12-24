#include <common>
#include <atmosphere>

uniform mat4 uInverseView;        // rotation only
uniform vec2 uTanHalfFov;         // horizontal, vertical
uniform float uLensShift;
uniform float uClock;
uniform float uPixelAngle;
in vec2 vUv;
layout(location = 0) out vec4 outColor;

float ridge(float angle) {
  // Sampled on a circle, so the hills join up behind the viewer.
  vec2 p = vec2(cos(angle), sin(angle));
  return 0.0037 + 0.036 * pow(fbm(p * 2.6 + 9.0), 1.9) + 0.0056 * fbm(p * 15.0);
}

vec3 stars(vec3 dir) {
  // Cells on a cube face keep density even and never bunch up at the zenith.
  vec3 a = abs(dir);
  float m = max(a.x, max(a.y, a.z));
  vec2 face = m == a.x ? dir.yz / a.x : m == a.y ? dir.xz / a.y : dir.xy / a.z;
  uint side = m == a.x ? 1u : m == a.y ? 2u : 3u;
  vec2 g = face * 90.0;
  ivec2 id = ivec2(floor(g));
  uint h = cellHash(side * 7919u, id);
  if (unit(h) > 0.075) return vec3(0.0);
  vec2 at = vec2(unit(pcg(h + 1u)), unit(pcg(h + 2u))) * 0.7 + 0.15;
  float d = length(fract(g) - at) / (130.0 * uPixelAngle);
  float bright = pow(unit(pcg(h + 3u)), 7.0) * 0.9 + 0.025;
  float twinkle = 0.85 + 0.15 * sin(uClock * (1.0 + 2.0 * unit(pcg(h + 4u))) + float(h & 255u));
  vec3 tint = mix(vec3(1.0, 0.85, 0.7), vec3(0.75, 0.88, 1.0), unit(pcg(h + 5u)));
  return tint * bright * twinkle * exp(-d * d * 2.6);
}

/** Villages along the far shore: a few warm points under the hills. */
float farShore(vec3 dir, float angle) {
  float a = angle * 240.0;
  int id = int(floor(a));
  uint h = cellHash(91u, ivec2(id, 0));
  if (unit(h) > 0.75 * smoothstep(0.45, 0.8, valueNoise(vec2(angle * 5.0, 3.0)))) return 0.0;
  vec2 off = vec2((fract(a) - 0.2 - 0.6 * unit(pcg(h + 1u))) / 240.0, dir.y - 0.0012 - 0.007 * pow(unit(pcg(h + 2u)), 3.0));
  float d = length(off) / uPixelAngle;
  return exp(-d * d * 1.4) * (0.10 + 0.35 * pow(unit(pcg(h + 3u)), 4.0));
}

void main() {
  vec2 p = (vUv * 2.0 - 1.0) * uTanHalfFov + vec2(uLensShift, 0.0);
  vec3 dir = normalize(mat3(uInverseView) * vec3(p, -1.0));
  vec3 color = skyRadiance(dir);
  float haze = exp(-max(dir.y, 0.0) * 9.0);
  color += 0.25 * stars(dir) * (1.0 - haze) * smoothstep(0.02, 0.35, dir.y);

  // Long, thin cloud, lit from below by what is left of the sun.
  vec2 plane = dir.xz / (dir.y + 0.10);
  float cloud = smoothstep(0.46, 0.80, fbm(plane * vec2(0.55, 1.9) + uClock * 0.003)) * smoothstep(0.015, 0.12, dir.y);
  vec3 under = skyRadiance(normalize(vec3(dir.x, 0.012, dir.z)));
  color = mix(color, mix(vec3(0.085, 0.105, 0.190), under, 0.55 * exp(-dir.y * 7.0)), cloud * 0.75);

  float angle = atan(dir.z, dir.x);
  float skyline = ridge(angle);
  float land = 1.0 - smoothstep(skyline - 0.0009, skyline + 0.0009, dir.y);
  vec3 hills = mix(vec3(0.030, 0.044, 0.085), skyRadiance(vec3(dir.x, 0.0, dir.z)), 0.18 + 0.22 * exp(-max(dir.y, 0.0) * 90.0));
  // Their foot drowns in the same haze as the far sea, so there is no line between them. Before there is a city there is
  // no sea either, and the haze goes on downwards.
  hills = mix(hills, hazeTowards(vec3(dir.x, 0.0, dir.z)), exp(-max(dir.y, 0.0) * 170.0));
  color = mix(color, hills, land);
  if (dir.y > -0.002 && dir.y < 0.016) color += vec3(1.6, 1.056, 0.544) * farShore(dir, angle);
  outColor = vec4(color, 1.0);
}
