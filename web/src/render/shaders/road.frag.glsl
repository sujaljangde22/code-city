#include <common>
#include <atmosphere>
uniform vec3 cameraPosition;
uniform float uFlowTime;
uniform float uReach;     // metres the roads have grown since the file was selected
uniform float uHidden;    // 1 in the pass that draws what stands behind buildings
in vec3 vWorld;
in float vAlong;
in float vSide;
flat in float vIncoming;
in float vShown;
layout(location = 0) out vec4 outColor;

const vec3 OUTGOING = vec3(1.0, 0.60, 0.17);
const vec3 INCOMING = vec3(0.22, 0.78, 0.86);

void main() {
  float grown = 1.0 - smoothstep(uReach - 24.0, uReach, vAlong);
  if (vShown * grown <= 0.001) discard;
  float edge = 1.0 - vSide * vSide;
  float w = fwidth(vAlong) / 34.0;
  // Lights with a tail behind them: away from the file when it imports, towards it when it is imported.
  float phase = vAlong / 34.0 + (vIncoming > 0.5 ? uFlowTime : -uFlowTime);
  float head = fract(vIncoming > 0.5 ? -phase : phase);
  float comet = pow(head, 5.0) * smoothstep(1.0, 0.97 - w, head);
  comet = mix(comet, 0.155, smoothstep(0.2, 0.7, w));
  vec3 tint = vIncoming > 0.5 ? INCOMING : OUTGOING;
  vec3 color = tint * (0.30 * edge + 3.4 * comet * edge * edge) + vec3(0.7) * comet * pow(edge, 4.0);
  float strength = 1.0;
  if (uHidden > 0.5) {
    // Behind buildings a road is a row of dots: none up close, where it would look like a line drawn on a facade, and
    // clearer from afar, where buildings hide most streets.
    float dots = stripes(vAlong / 9.0, 0.0, 0.4, fwidth(vAlong) / 9.0);
    strength = 0.7 * dots * smoothstep(180.0, 1300.0, distance(cameraPosition, vWorld));
  }
  float air = fogTransmittance(cameraPosition, vWorld);
  outColor = vec4(color * strength * vShown * grown * uFocus * mix(0.4, 1.0, air), 0.0);
}
