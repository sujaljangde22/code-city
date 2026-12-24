#include <common>
#include <atmosphere>
uniform vec3 cameraPosition;
uniform float uFlowTime;
in vec3 vWorld;
in vec3 vNormal;
in float vAlong;
flat in float vCoupling;
flat in float vShown;
layout(location = 0) out vec4 outColor;

const vec3 HIDDEN = vec3(0.92, 0.30, 0.52);

void main() {
  vec3 view = normalize(cameraPosition - vWorld);
  float facing = abs(dot(normalize(vNormal), view));
  float rim = pow(1.0 - facing, 1.6);
  // Coupling has no direction, so pulses run both ways.
  float there = pow(0.5 + 0.5 * cos((vAlong / 46.0 - uFlowTime * 0.6) * 2.0 * PI), 14.0);
  float back = pow(0.5 + 0.5 * cos((vAlong / 46.0 + uFlowTime * 0.6) * 2.0 * PI), 14.0);
  // Rings along the tube show its course even where no pulse is passing.
  float rings = stripes(vAlong / 7.0, 0.0, 0.16, fwidth(vAlong) / 7.0);
  float light = 0.05 + 0.42 * rim + 0.30 * rings + 0.8 * (there + back) * facing;
  outColor = vec4(HIDDEN * light * mix(0.8, 1.7, vCoupling) * vShown * uFocus, 0.0);
}
