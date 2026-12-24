#include <common>
#include <state>
uniform vec4 uMapRect;
in vec3 position;
in vec4 aRect;
in ivec3 aFire;
out vec2 vOffset;
flat out float vHeat;
flat out float vTop;
void main() {
  Building b = buildingAt(aFire.y, aFire.z);
  float heat = b.heat;
  float phase = float(aFire.x) * 2.4;
  vHeat = heat * (0.82 + 0.10 * sin(uClock * 9.0 + phase) + 0.08 * sin(uClock * 14.3 + phase * 1.7));
  vTop = b.height - b.sunk;
  vOffset = position.xy;
  float reach = max(aRect.z, aRect.w) + 46.0;
  vec2 uv = (aRect.xy + position.xy * reach - uMapRect.xy) * uMapRect.zw;
  gl_Position = heat > 0.02 ? vec4(uv * 2.0 - 1.0, 0.0, 1.0) : vec4(0.0, 0.0, 2.0, 1.0);
}
