#include <common>
#include <state>

uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;

in vec3 position;   // unit box corner
in vec3 normal;
in vec4 aRect;
in uvec2 aLayer;    // layer, district
in float aFile;     // -1 when the instance is not a lot

out vec3 vWorld;
out vec2 vInRect;   // metres from the rectangle's centre
flat out vec3 vNormal;
flat out vec2 vHalf;
flat out int vLayer;
flat out float vPresence;

const float TOP[5] = float[5](0.01, 0.02, 0.14, 0.16, 0.19);

void main() {
  int layer = int(aLayer.x);
  vec3 world = vec3(aRect.x + position.x * aRect.z, position.y * TOP[layer], aRect.y + position.z * aRect.w);
  vWorld = world;
  vInRect = position.xz * aRect.zw;
  vNormal = normal;
  vHalf = aRect.zw;
  vLayer = layer;
  vPresence = aFile >= 0.0 ? buildingAt(int(aFile), int(aLayer.y)).presence : 1.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
  // The layers are centimetres apart, which a depth buffer cannot tell from kilometres away.
  gl_Position.z -= float(layer) * 5e-7 * gl_Position.w;
}
