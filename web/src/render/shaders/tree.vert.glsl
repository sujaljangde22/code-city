#include <common>
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
in vec3 position;   // on a ball of radius 1, or on the trunk: y is -3 at its foot and -2 at its top, see life.ts
in vec4 aTree;      // x, z, radius, chance
out vec3 vWorld;
out vec3 vNormal;
out float vUp;      // 0 at the foot of the crown, 1 at its top; -1 on the trunk
flat out float vChance;

const float CLEAR = 2.3;  // metres under a crown: room to walk

void main() {
  float radius = aTree.z, tall = 1.15 + 0.5 * aTree.w;
  vec3 crown = vec3(0.0, CLEAR + 0.95 * tall * radius, 0.0);
  if (position.y < -1.5) {
    bool foot = position.y < -2.5;
    vWorld = vec3(position.xz * radius * (foot ? 0.095 : 0.055), foot ? 0.0 : crown.y).xzy;
    vNormal = vec3(position.x, 0.0, position.z);
    vUp = -1.0;
  } else {
    // A crown is lumpy and taller than wide, and no two are alike.
    float lump = 0.76 + 0.30 * valueNoise(position.xz * 1.7 + position.y * 1.3 + aTree.w * 40.0)
      + 0.24 * valueNoise(position.xy * 3.3 + position.z * 2.1 + aTree.w * 23.0);
    vWorld = crown + position * lump * vec3(1.0, tall, 1.0) * radius;
    vNormal = normalize(position + vec3(0.0, 0.25, 0.0));
    vUp = position.y * 0.5 + 0.5;
  }
  vWorld.xz += aTree.xy;
  vChance = aTree.w;
  gl_Position = projectionMatrix * viewMatrix * vec4(reflected(vWorld), 1.0);
}
