#include <common>
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 cameraPosition;
uniform float uPixelAngle;
uniform float uTime;
uniform int uSnapshots;
in vec4 aLine;     // x, z and the unit normal to the right of the way out
in vec4 aFlow;     // metres from the selected file, side, half width, incoming
in uvec4 aMask;    // bit s: some import on this stretch exists in snapshot s
out vec3 vWorld;
out float vAlong;
out float vSide;
flat out float vIncoming;
out float vShown;

float exists(int s) { return float((aMask[s >> 5] >> uint(s & 31)) & 1u); }

void main() {
  int s0 = int(uTime);
  vShown = mix(exists(s0), exists(min(s0 + 1, uSnapshots - 1)), fract(uTime));
  float lane = aFlow.w > 0.5 ? -1.0 : 1.0;
  float dist = distance(vec3(aLine.x, 0.0, aLine.y), cameraPosition);
  // Traffic keeps to the right, and a lane stays at least a pixel or so wide from afar.
  float halfWidth = max(aFlow.z, 0.8 * uPixelAngle * dist);
  float offset = lane * (halfWidth + 0.35) + aFlow.y * halfWidth;
  vWorld = vec3(aLine.x + aLine.z * offset, 0.42, aLine.y + aLine.w * offset);
  vAlong = aFlow.x;
  vSide = aFlow.y;
  vIncoming = aFlow.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  gl_Position.z -= 4e-6 * gl_Position.w;
}
