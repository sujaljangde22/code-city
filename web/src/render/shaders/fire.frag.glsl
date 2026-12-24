#include <common>
#include <atmosphere>
uniform vec3 cameraPosition;
uniform float uClock;
in vec2 vCorner;
in vec3 vWorld;
flat in float vLife;
flat in float vHeat;
flat in float vKind;
flat in vec2 vNoiseAt;
layout(location = 0) out vec4 outColor;

void main() {
  float air = fogTransmittance(cameraPosition, vWorld);
  if (vKind > 0.5) {
    float d = dot(vCorner, vCorner);
    outColor = vec4(vec3(1.0, 0.42, 0.10) * 3.2 * exp(-3.5 * d) * (1.0 - vLife) * vHeat * air, 0.0);
    return;
  }
  // A tongue: broad at the root, so that neighbours run together, drawn to a point, its outline torn by rising noise.
  vec2 p = vCorner;
  float height = p.y * 0.5 + 0.5;
  vec2 q = vNoiseAt + vec2(p.x * 1.5, p.y * 1.1 - uClock * 2.3);
  float tear = fbm(q) - 0.45;
  p.x += tear * 1.9 * height * (1.2 - 0.4 * height);
  // Widest a little above the foot.
  float width = 0.74 * (0.55 + 1.9 * height) * pow(1.0 - height, 1.35) + 0.02;
  float body = (1.0 - smoothstep(width * 0.1, width, abs(p.x))) * smoothstep(0.0, 0.10, height);
  float density = body * smoothstep(1.0, 0.40, height + tear * 1.5);
  float fade = smoothstep(0.0, 0.12, vLife) * pow(1.0 - vLife, 0.8);
  float heat = density * fade;
  float hot = clamp(heat * 1.35 - height * 0.38, 0.0, 1.0);
  vec3 color = mix(vec3(0.85, 0.10, 0.012), vec3(1.0, 0.40, 0.055), smoothstep(0.04, 0.42, hot));
  color = mix(color, vec3(1.0, 0.80, 0.36), smoothstep(0.42, 0.95, hot));
  outColor = vec4(color * heat * (0.55 + 2.0 * hot) * mix(0.7, 1.15, vHeat) * air * mix(1.0, 0.30, uFocus), 0.0);
}
