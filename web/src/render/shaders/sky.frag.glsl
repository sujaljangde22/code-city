#include <common>
#include <atmosphere>

uniform mat4 uInverseView;        // rotation only
uniform vec2 uTanHalfFov;         // horizontal, vertical
uniform float uClock;
uniform float uPixelAngle;
in vec2 vUv;
layout(location = 0) out vec4 outColor;

float ridge(float angle) {
  // Sampled on a circle, so the hills join up behind the viewer.
  vec2 p = vec2(cos(angle), sin(angle));
  return 0.006 + 0.058 * pow(fbm(p * 2.6 + 9.0), 1.9) + 0.009 * fbm(p * 15.0);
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
  vec2 p = (vUv * 2.0 - 1.0) * uTanHalfFov;
  vec3 dir = normalize(mat3(uInverseView) * vec3(p, -1.0));
  vec3 color = skyRadiance(dir);
  float haze = exp(-max(dir.y, 0.0) * 9.0);
  color += stars(dir) * (1.0 - haze) * smoothstep(0.02, 0.35, dir.y);

  // Thin high cloud, lit from behind by the moon.
  vec2 plane = dir.xz / (dir.y + 0.22);
  float cloud = smoothstep(0.42, 0.85, fbm(plane * 1.4 + uClock * 0.004)) * smoothstep(0.03, 0.3, dir.y);
  float toMoon = max(dot(dir, uMoonDir), 0.0);
  color = mix(color, vec3(0.010, 0.020, 0.026) + vec3(0.05, 0.065, 0.075) * pow(toMoon, 14.0), cloud * 0.55);

  // Moon: a disc with maria and a soft limb.
  float away = acos(clamp(dot(dir, uMoonDir), -1.0, 1.0));
  float radius = 0.0125;
  if (away < radius * 1.2) {
    vec3 side = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
    vec2 q = vec2(dot(dir, side), dot(dir, cross(side, uMoonDir))) / radius;
    float disc = 1.0 - smoothstep(0.94, 1.02, length(q));
    float maria = 0.62 + 0.55 * smoothstep(0.35, 0.65, fbm(q * 1.7 + 3.0));
    color = mix(color, vec3(1.9, 1.85, 1.65) * maria * (0.75 + 0.25 * sqrt(max(0.0, 1.0 - dot(q, q)))), disc * (1.0 - cloud * 0.5));
  }

  float angle = atan(dir.z, dir.x);
  float skyline = ridge(angle);
  float land = 1.0 - smoothstep(skyline - 0.0012, skyline + 0.0012, dir.y);
  vec3 hills = mix(vec3(0.0040, 0.0090, 0.0115), skyRadiance(vec3(dir.x, 0.0, dir.z)), 0.62 + 0.38 * exp(-max(dir.y, 0.0) * 60.0));
  color = mix(color, hills, land * step(0.0, dir.y));
  // Before there is a city there is no sea either: let the haze sink into dark water.
  color = mix(color, vec3(0.0022, 0.0074, 0.0098), 1.0 - exp(min(dir.y, 0.0) * 9.0));
  if (dir.y > -0.002 && dir.y < 0.016) color += vec3(1.0, 0.62, 0.28) * farShore(dir, angle);
  outColor = vec4(color, 1.0);
}
