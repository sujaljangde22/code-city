#include <common>
#include <state>
#include <massing>
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec3 cameraPosition;
in vec4 position;            // quad corner, particle index, kind (0 flame, 1 ember)
in vec4 aRect;
in vec2 aLedges;
in ivec3 aFire;              // place in the list, file, district
out vec2 vCorner;
out vec3 vWorld;
flat out float vLife;
flat out float vHeat;
flat out float vKind;
flat out vec2 vNoiseAt;

void main() {
  Building b = buildingAt(aFire.y, aFire.z);
  float heat = b.heat;
  if (heat < 0.02 || b.height <= 0.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }

  uint seed = buildingSeed(aFire.y);
  int tier = b.height > aLedges.y ? 2 : b.height > aLedges.x ? 1 : 0;
  vec2 roof, center;
  tierShape(tier, aRect, seed, roof, center);
  uint r = pcg(uint(position.z) * 7919u + seed);
  float spread = min(min(roof.x, roof.y), 14.0);
  float scale = clamp(spread * 0.85, 3.0, 9.0) * mix(0.55, 1.0, heat);

  float rate = mix(0.55, 0.95, unit(pcg(r + 1u)));
  float life = fract(uClock * rate + unit(pcg(r + 2u)));
  uint turn = pcg(r + uint(floor(uClock * rate + unit(pcg(r + 2u)))));
  vec2 at = (vec2(unit(pcg(turn + 3u)), unit(pcg(turn + 4u))) * 2.0 - 1.0);
  bool ember = position.w > 0.5;
  // Two flames in five stand along the parapet, so the roof's outline burns as well as its middle.
  bool edge = !ember && unit(pcg(turn + 5u)) < 0.4;
  if (edge) { if (abs(at.x) * roof.y > abs(at.y) * roof.x) at.x = sign(at.x); else at.y = sign(at.y); }
  vec3 base = vec3(aRect.x + center.x + at.x * roof.x * (edge ? 0.93 : 0.75), b.height - b.sunk - PARAPET, aRect.y + center.y + at.y * roof.y * (edge ? 0.93 : 0.75));

  vec3 p = base;
  float size;
  if (ember) {
    float t = life;
    p.y += t * scale * 7.0;
    p.xz += vec2(sin(t * 9.0 + float(r & 63u)), cos(t * 7.0 + float(r & 31u))) * scale * 0.35 * t + vec2(0.9, 0.4) * t * t * scale * 2.2;
    size = 0.13;
  } else {
    // A flame keeps its foot on the roof. It shoots up, wavers and dies down where it stands, taller towards the middle.
    size = scale * mix(0.6, 1.0, unit(pcg(turn + 6u))) * mix(1.0, 0.72, max(abs(at.x), abs(at.y))) * (0.35 + 0.65 * sin(PI * pow(life, 0.7)));
  }
  vec3 toCamera = normalize(cameraPosition - p);
  vec3 side = normalize(vec3(toCamera.z, 0.0, -toCamera.x));
  vec3 up = ember ? cross(toCamera, side) : normalize(mix(cross(toCamera, side), vec3(0.0, 1.0, 0.0), 0.75));
  if (ember) size = max(size, 0.0007 * distance(p, cameraPosition));
  vec2 reach = ember ? position.xy : vec2(position.x * 1.15, position.y * 1.45 + 1.25);
  vec3 world = p + (side * reach.x + up * reach.y) * size + toCamera * size * (ember ? 0.6 : 0.25);
  vCorner = position.xy;
  vWorld = world;
  vLife = life;
  vHeat = heat;
  vKind = position.w;
  vNoiseAt = vec2(unit(pcg(turn + 8u)), unit(pcg(turn + 9u))) * 50.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(reflected(world), 1.0);
}
