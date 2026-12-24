#include <common>
#include <state>
uniform vec4 uMapRect;
uniform sampler2D uFlames;
in vec3 position;
in vec4 aRect;
in ivec3 aFire;
out vec2 vOffset;
flat out float vHeat;
flat out float vTop;
void main() {
  Building b = buildingAt(aFire.y, aFire.z);
  int s0 = int(uTime), s1 = min(s0 + 1, uSnapshots - 1);
  float heat = mix(texelFetch(uFlames, ivec2(s0, aFire.x), 0).r, texelFetch(uFlames, ivec2(s1, aFire.x), 0).r, fract(uTime)) * b.presence;
  float phase = float(aFire.x) * 2.4;
  vHeat = heat * (0.82 + 0.10 * sin(uClock * 9.0 + phase) + 0.08 * sin(uClock * 14.3 + phase * 1.7));
  vTop = b.height - b.sunk;
  vOffset = position.xy;
  float reach = max(aRect.z, aRect.w) + 46.0;
  vec2 uv = (aRect.xy + position.xy * reach - uMapRect.xy) * uMapRect.zw;
  gl_Position = heat > 0.02 ? vec4(uv * 2.0 - 1.0, 0.0, 1.0) : vec4(0.0, 0.0, 2.0, 1.0);
}
