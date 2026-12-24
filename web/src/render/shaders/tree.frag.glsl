#include <common>
#include <atmosphere>
#include <light>
#include <leaves>
uniform vec3 cameraPosition;
uniform float uPixelAngle;
in vec3 vWorld;
in vec3 vNormal;
in float vUp;
flat in float vChance;
layout(location = 0) out vec4 outColor;

/** Smooth noise in space, three independent values from -0.5 to 0.5. In a plane it would streak where a crown bends away. */
vec3 noise3(vec3 p) {
  ivec3 cell = ivec3(floor(p));
  vec3 f = fract(p), sum = vec3(0.0);
  f = f * f * (3.0 - 2.0 * f);
  for (int i = 0; i < 8; i++) {
    ivec3 corner = ivec3(i & 1, (i >> 1) & 1, i >> 2);
    vec3 w = mix(1.0 - f, f, vec3(corner));
    uint h = cellHash(uint(cell.z + corner.z), cell.xy + corner.xy);
    sum += w.x * w.y * w.z * vec3(float(h & 1023u), float((h >> 10) & 1023u), float((h >> 20) & 1023u)) / 1023.0;
  }
  return sum - 0.5;
}

void main() {
  vec3 view = cameraPosition - vWorld;
  float dist = length(view);
  view /= dist;
  // What is right before the eye dissolves, so no tree ever fills the picture.
  if (dist < 0.9 + 0.7 * unit(cellHash(9u, ivec2(gl_FragCoord.xy)))) discard;
  vec3 n = normalize(vNormal);
  if (vUp < 0.0) {
    vec3 bark = vec3(0.052, 0.042, 0.033) * (0.45 + 1.1 * valueNoise(vec2(atan(n.z, n.x) * 5.0, vWorld.y * 2.2)));
    vec3 light = KEY_LIGHT * max(dot(n, uKeyDir), 0.0) * keyShadow(vWorld, n) + skyRadiance(n) * 0.8 + lampLight(vWorld.xz, vWorld.y) * 1.8;
    outColor = vec4(applyFog(receded(bark * light, uFocus), cameraPosition, vWorld), 1.0);
    return;
  }
  // Up close the crown is made of tufts: each has its own slope, and between those at the edge the sky shows.
  float pixel = dist * uPixelAngle, leafy = 1.0 - smoothstep(0.015, 0.06, pixel), sprig = 1.0;
  if (leafy > 0.0) {
    vec3 tuft = noise3(vWorld * 1.9), leaves = noise3(vWorld * 11.0);
    float close = 1.0 - smoothstep(0.004, 0.014, pixel);
    if (close > 0.0) leaves = mix(leaves, leaves * 0.7 + noise3(vWorld * 29.0) * 0.9, close);
    if (dot(n, view) + tuft.x * 0.5 < leafy * (0.26 + 0.9 * leaves.y)) discard;
    n = normalize(n + leafy * (tuft * 2.0 + leaves * 1.6));
    sprig = mix(1.0, 0.55 + 0.85 * smoothstep(-0.24, 0.24, leaves.z + tuft.z * 0.4), leafy);
  }
  vec3 leaf = mix(vec3(0.030, 0.052, 0.026), vec3(0.058, 0.070, 0.028), vChance);
  vec3 sky = skyRadiance(normalize(n + vec3(0.0, 0.5, 0.0))) * 1.2 * mix(0.35, 1.0, vUp);
  vec3 key = KEY_LIGHT * max(dot(n, uKeyDir) * 0.8 + 0.2, 0.0) * keyShadow(vWorld, n);
  vec3 color = leaf * sprig * tufts(vWorld, n) * (key + sky + lampLight(vWorld.xz, vWorld.y) * 2.2);
  outColor = vec4(applyFog(receded(color, uFocus), cameraPosition, vWorld), 1.0);
}
