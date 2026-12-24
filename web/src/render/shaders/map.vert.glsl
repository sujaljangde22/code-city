#include <common>
uniform vec4 uMapRect;
in vec3 position;
in vec3 aLamp;    // x, z, brightness
in float aReach;
out vec2 vOffset;
flat out float vBright;
void main() {
  vOffset = position.xy;
  vBright = aLamp.z;
  vec2 uv = (aLamp.xy + position.xy * aReach - uMapRect.xy) * uMapRect.zw;
  gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
}
