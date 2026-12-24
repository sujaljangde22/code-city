#include <common>
#include <state>
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 cameraPosition;
uniform float uPixelAngle;
in vec3 position;    // t along the tunnel, cos and sin around it
in vec4 aEnds;       // x, z of both buildings
in float aCoupling;  // 0..1
in ivec4 aFiles;     // file, district, file, district
out vec3 vWorld;
out vec3 vNormal;
out float vAlong;
flat out float vCoupling;
flat out float vShown;

vec3 curve(float t, vec3 a, vec3 b, float depth) {
  // Straight down, level under the city, straight up.
  vec3 p1 = vec3(a.x, -depth, a.z), p2 = vec3(b.x, -depth, b.z);
  p1.xz = mix(a.xz, b.xz, 0.12);
  p2.xz = mix(a.xz, b.xz, 0.88);
  float u = 1.0 - t;
  return u * u * u * a + 3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t * b;
}

void main() {
  vec3 a = vec3(aEnds.x, 0.0, aEnds.y), b = vec3(aEnds.z, 0.0, aEnds.w);
  float span = distance(a, b);
  float depth = 16.0 + min(span * 0.16, 70.0);
  float t = position.x;
  vec3 center = curve(t, a, b, depth);
  vec3 ahead = normalize(curve(t + 0.01, a, b, depth) - curve(t - 0.01, a, b, depth));
  vec3 side = normalize(cross(ahead, vec3(0.0, 1.0, 0.001)));
  vec3 up = cross(side, ahead);
  float radius = max(mix(0.9, 2.6, aCoupling), 1.1 * uPixelAngle * distance(center, cameraPosition));
  vNormal = side * position.y + up * position.z;
  vWorld = center + vNormal * radius;
  vAlong = t * span;
  vCoupling = aCoupling;
  vShown = min(buildingAt(aFiles.x, aFiles.y).presence, buildingAt(aFiles.z, aFiles.w).presence);
  gl_Position = vShown > 0.0 ? projectionMatrix * viewMatrix * vec4(vWorld, 1.0) : vec4(0.0);
}
