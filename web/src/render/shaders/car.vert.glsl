#include <common>
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 cameraPosition;
uniform float uClock;
uniform float uPixelAngle;
in vec3 position;   // a car one unit long, high and wide that drives towards +x
in vec3 normal;
in vec4 aLane;      // the loop it drives: centre and half sizes
in vec3 aCar;       // how far along the loop it starts, metres per second, chance
out vec3 vWorld;
out vec3 vNormal;   // as if it drove towards +x, like vBody
out vec3 vFacing;   // the same in the world
out vec3 vBody;
flat out float vChance;
flat out float vScale;
flat out float vThere;  // 0 = right where the eye is, 1 = elsewhere

/** Where a car is on its lane after `way` metres, and where it is heading. */
void onLane(vec2 size, float way, out vec2 at, out vec2 ahead) {
  if (way < 2.0 * size.x) { at = vec2(-size.x + way, size.y); ahead = vec2(1.0, 0.0); return; }
  way -= 2.0 * size.x;
  if (way < 2.0 * size.y) { at = vec2(size.x, size.y - way); ahead = vec2(0.0, -1.0); return; }
  way -= 2.0 * size.y;
  if (way < 2.0 * size.x) { at = vec2(size.x - way, -size.y); ahead = vec2(-1.0, 0.0); return; }
  way -= 2.0 * size.x;
  at = vec2(-size.x, -size.y + way);
  ahead = vec2(0.0, 1.0);
}

void main() {
  vec2 at, ahead;
  onLane(aLane.zw, mod(aCar.x + aCar.y * uClock, 4.0 * (aLane.z + aLane.w)), at, ahead);
  vec3 middle = vec3(aLane.x + at.x, 0.05, aLane.y + at.y);
  // A far car is drawn larger than life, or it would flicker between pixels.
  vScale = max(1.0, 0.5 * distance(middle, cameraPosition) * uPixelAngle);
  vec3 p = position * vec3(4.3, 1.45, 1.85) * vec3(max(1.0, vScale * 0.6), vScale, vScale);
  vWorld = middle + vec3(ahead.x * p.x - ahead.y * p.z, p.y, ahead.y * p.x + ahead.x * p.z);
  vNormal = normal;
  vFacing = vec3(ahead.x * normal.x - ahead.y * normal.z, normal.y, ahead.y * normal.x + ahead.x * normal.z);
  vThere = smoothstep(2.6, 4.2, distance(middle + vec3(0.0, 1.0, 0.0), cameraPosition));
  vBody = position;
  vChance = aCar.z;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
