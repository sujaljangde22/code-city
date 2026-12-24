#include <common>
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 cameraPosition;
uniform float uPixelAngle;
in vec3 position;   // post: metres, arm along +x. glow: quad corner
in vec3 aLamp;      // x, z, brightness
in float aAngle;
out vec2 vCorner;
out vec3 vWorld;
flat out float vPower;

void main() {
  bool small = aLamp.z < 0.6;
  float size = small ? 0.56 : 1.0;
  mat2 turn = mat2(cos(aAngle), sin(aAngle), -sin(aAngle), cos(aAngle));
#ifdef GLOW
  vec3 head = vec3(aLamp.x, 7.35 * size, aLamp.y);
  head.xz += turn * vec2(1.5 * size, 0.0);
  float dist = distance(head, cameraPosition);
  float radius = 0.36 * size;
  float drawn = max(radius, 1.25 * uPixelAngle * dist);
  // Far lamps are drawn larger than life, so they give up brightness in return, though not all of it.
  // Those along the quay are dim, or they would draw a bright line around the whole island.
  bool quay = !small && aLamp.z < 0.8;
  vPower = aLamp.z * pow(radius / drawn, 1.25) * 7.0 * (quay ? 0.45 : 1.0);
  vCorner = position.xy;
  vWorld = head;
  vec4 at = viewMatrix * vec4(reflected(head), 1.0);
  at.xy += position.xy * drawn * 5.0;
  at.z += 0.4;
  gl_Position = projectionMatrix * at;
#else
  vec3 p = position * size;
  p.xz = turn * p.xz;
  vWorld = p + vec3(aLamp.x, 0.0, aLamp.y);
  vCorner = vec2(position.y, 0.0);
  vPower = 1.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
#endif
}
