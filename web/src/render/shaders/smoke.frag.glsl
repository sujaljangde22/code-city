#include <common>
#include <atmosphere>
uniform vec3 cameraPosition;
in vec2 vCorner;
in vec3 vWorld;
flat in float vLife;
flat in float vAlpha;
flat in vec2 vNoiseAt;
flat in vec2 vSpin;
layout(location = 0) out vec4 outColor;

void main() {
  float d = length(vCorner);
  if (d > 1.0) discard;
  vec2 p = mat2(vSpin.x, vSpin.y, -vSpin.y, vSpin.x) * vCorner;
  float n = fbm(p * 1.7 + vNoiseAt);
  float ahead = fbm(p * 1.7 + vNoiseAt + vec2(-0.22, 0.26));  // towards the light
  float body = smoothstep(1.0, 0.25, d + (n - 0.5) * 1.1);
  float alpha = body * vAlpha * 0.42;
  float lit = clamp(0.55 + (n - ahead) * 3.2 + vCorner.y * 0.25, 0.12, 1.4);
  vec3 color = KEY_LIGHT * 0.34 * lit + SODIUM * 0.050 * exp(-vLife * 4.0) * (1.0 - vCorner.y * 0.5);
  color = applyFog(color, cameraPosition, vWorld) * mix(1.0, 0.3, uFocus);
  outColor = vec4(color * alpha, alpha);
}
