#include <common>
#include <atmosphere>
#include <light>

uniform vec3 cameraPosition;
uniform float uGlass;
in vec3 vWorld;
in vec3 vNormal;
layout(location = 0) out vec4 outColor;

/** The strip between the outer streets and the quay: grass in the dark, then stone. */
void main() {
  vec3 view = normalize(cameraPosition - vWorld);
  vec3 n = normalize(vNormal);
  bool quay = n.y < 0.5;
  vec3 albedo = quay
    ? vec3(0.13, 0.135, 0.135) * (0.6 + 0.6 * fbm(vec2(vWorld.x + vWorld.z, vWorld.y * 3.0) * 0.6))
    : vec3(0.030, 0.042, 0.032) * (0.6 + 0.9 * fbm(vWorld.xz * 0.12));
  vec3 lamps = lampLight(vWorld.xz, 0.0);
  vec3 incoming = MOONLIGHT * max(dot(n, uMoonDir), 0.0) * moonShadow(vWorld, n) * 0.8 + skyRadiance(n) * 1.6 + lamps * 1.6 + fireLight(vWorld.xz, 0.0);
  vec3 color = albedo * incoming;
  float alpha = 1.0;
  if (uGlass > 0.0 && !quay) {
    color = mix(color, color * 0.30 + vec3(0.0015, 0.0042, 0.0052), uGlass);
    alpha = mix(1.0, mix(0.42, 0.96, pow(1.0 - max(view.y, 0.0), 5.0)), uGlass);
  }
  outColor = vec4(applyFog(color, cameraPosition, vWorld), alpha);
}
