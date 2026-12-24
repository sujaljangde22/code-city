#include <common>
#include <state>
#include <massing>
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 cameraPosition;
in vec4 position;            // quad corner, particle index, unused
in vec4 aRect;
in ivec3 aFire;              // rank, file, district
in float aStrength;
out vec2 vCorner;
out vec3 vWorld;
flat out float vLife;
flat out float vAlpha;
flat out vec2 vNoiseAt;
flat out vec2 vSpin;

const float PUFFS = 26.0;

void main() {
  Building b = buildingAt(aFire.y, aFire.z);
  // The prediction was made at the last snapshot and says nothing about earlier ones.
  float now = smoothstep(float(uSnapshots) - 2.6, float(uSnapshots) - 1.2, uTime + step(float(uSnapshots), 1.5) * 2.0);
  float alpha = now * b.presence * aStrength;
  if (alpha < 0.01 || b.height <= 0.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
  uint seed = buildingSeed(aFire.y);
  float period = 17.0;
  float phase = uClock / period + position.z / PUFFS + hash1(seed);
  float life = fract(phase);
  uint r = pcg(seed + uint(position.z) * 131u + uint(int(floor(phase))) * 17u);
  float width = clamp(min(aRect.z, aRect.w), 3.0, 12.0);
  vec2 wander = vec2(unit(r), unit(pcg(r + 1u))) * 2.0 - 1.0;
  float rise = 1.0 - pow(1.0 - life, 1.5);
  vec3 p = vec3(aRect.x, b.height - b.sunk + 0.5, aRect.y);
  p.y += rise * (52.0 + width * 5.0);
  p.xz += wander * width * (0.25 + 0.55 * life);
  p.xz += vec2(0.92, 0.38) * life * life * (34.0 + width * 3.0);
  p.xz += vec2(sin(life * 7.0 + float(seed & 15u)), cos(life * 5.0 + float(seed & 31u))) * 3.0 * life;
  float size = mix(width * 0.55, width * 1.25 + 12.0, pow(life, 0.8)) * mix(0.8, 1.15, unit(pcg(r + 2u)));
  vec3 toCamera = normalize(cameraPosition - p);
  vec3 side = normalize(vec3(toCamera.z, 0.0, -toCamera.x));
  vec3 up = cross(toCamera, side);
  vCorner = position.xy;
  vWorld = p + (side * position.x + up * position.y) * size;
  vLife = life;
  vAlpha = alpha * smoothstep(0.0, 0.07, life) * pow(1.0 - life, 1.3);
  vNoiseAt = vec2(unit(pcg(r + 3u)), unit(pcg(r + 4u))) * 40.0;
  float spin = (unit(pcg(r + 5u)) - 0.5) * (2.0 + 2.5 * life);
  vSpin = vec2(cos(spin), sin(spin));
  gl_Position = projectionMatrix * viewMatrix * vec4(reflected(vWorld), 1.0);
}
