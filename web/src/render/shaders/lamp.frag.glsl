#include <common>
#include <atmosphere>
uniform vec3 cameraPosition;
in vec2 vCorner;
in vec3 vWorld;
flat in float vPower;
layout(location = 0) out vec4 outColor;
void main() {
#ifdef GLOW
  float d = length(vCorner);
  float bulb = smoothstep(0.24, 0.10, d) + 0.055 * pow(max(0.0, 1.0 - d), 2.5);
  float air = fogTransmittance(cameraPosition, vWorld);
  outColor = vec4(mix(SODIUM, vec3(1.0, 0.74, 0.42), 0.35) * bulb * vPower * air * mix(1.0, 0.22, uFocus), 0.0);
#else
  outColor = vec4(applyFog(vec3(0.010, 0.011, 0.012) + SODIUM * 0.03 * smoothstep(5.0, 7.4, vCorner.x), cameraPosition, vWorld), 1.0);
#endif
}
