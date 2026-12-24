#include <common>
#include <atmosphere>
#include <light>
uniform vec3 cameraPosition;
in vec3 vWorld;
in vec3 vNormal;
in vec3 vFacing;
in vec3 vBody;
flat in float vChance;
flat in float vScale;
flat in float vThere;
layout(location = 0) out vec4 outColor;

const vec2 WHEEL = vec2(0.31, 0.215);  // from the middle of the car, and up
const float HIGH_BY_LONG = 1.45 / 4.3;

void main() {
  // No car drives through whoever is walking there: it dissolves on the way.
  if (vThere < 1.0 && unit(cellHash(7u, ivec2(gl_FragCoord.xy))) >= vThere) discard;
  vec3 paint = vChance < 0.34 ? vec3(0.62) : vChance < 0.56 ? vec3(0.30, 0.32, 0.35) : vChance < 0.76 ? vec3(0.035)
    : vChance < 0.88 ? vec3(0.38, 0.045, 0.035) : vec3(0.05, 0.13, 0.30);
  float up = max(vNormal.y, 0.0);
  bool window = vBody.y > 0.72 && vBody.y < 0.96 && vNormal.y < 0.95 && abs(vBody.x + 0.05) > 0.018;
  vec2 fromWheel = (vec2(abs(vBody.x), vBody.y) - WHEEL) * vec2(1.0, HIGH_BY_LONG);
  float wheel = length(fromWheel);
  bool tyre = abs(vBody.z) > 0.505, below = vBody.y < 0.165 && !tyre;
  if (tyre && wheel > 0.073) discard;
  if (tyre) paint = wheel < 0.043 ? vec3(0.22) : vec3(0.012);
  else if (abs(vNormal.z) > 0.7 && wheel < 0.086) paint = vec3(0.008);  // the arch around it
  if (below) paint = vec3(0.004);
  vec3 n = normalize(vFacing), view = normalize(cameraPosition - vWorld);
  vec3 light = skyRadiance(normalize(n + vec3(0.0, 0.6, 0.0))) * 1.5 + lampLight(vWorld.xz, 1.0) * (0.35 + 0.65 * up);
  vec3 color = window ? vec3(0.004) : paint * light * (0.45 + 0.55 * up);
  if (!tyre && !below) {
    vec3 r = reflect(-view, n);
    r.y = abs(r.y);
    color += skyRadiance(r) * (window ? 0.12 : 0.04) * (1.0 + 9.0 * pow(1.0 - max(dot(n, view), 0.0), 5.0));
  }
  color = receded(color, uFocus);
  // Two lamps at each end up close, one patch of light from afar.
  bool lamp = !tyre && !below && abs(vBody.z) > 0.28 && vBody.y > 0.34 && vBody.y < 0.49;
  float shine = mix(lamp ? 1.0 : 0.0, 0.35, smoothstep(1.0, 1.6, vScale)) / pow(vScale, 0.7) * mix(1.0, 0.25, uFocus);
  if (below) shine = 0.0;
  if (vNormal.x > 0.9) color += vec3(6.0, 5.28, 4.2) * shine;
  else if (vNormal.x < -0.9) color += vec3(4.0, 0.28, 0.08) * shine;
  outColor = vec4(applyFog(color, cameraPosition, vWorld), 1.0);
}
