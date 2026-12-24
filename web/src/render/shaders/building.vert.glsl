#include <common>
#include <state>
#include <massing>

uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;

in vec3 position;
in vec3 normal;
in float aPart;
in vec4 aRect;      // plot centre x, z and half size
in vec2 aLedges;
in float aFile;
in float aInfo;     // language + 32 role + 128 district + 2^23 when drawn as glass instead
#ifdef GLASS
in float aVeil;     // 0 solid .. 1 glass
flat out float vVeil;
#endif

#ifdef PICKING
flat out int vFile;
#endif
#ifdef COLOR_PASS
uniform float uPixelAngle;
uniform vec3 cameraPosition;
out vec3 vWorld;
out vec3 vLocal;            // metres, with y counted from the building's own ground floor
flat out vec3 vNormal;
flat out vec4 vBox;         // centre x, z and half size of this part
flat out vec4 vState;       // lit, heat, height, presence
flat out vec2 vSpan;        // bottom and top of this part
flat out ivec4 vInfo;       // file, language, role, part
#endif

void main() {
  int file = int(aFile), info = int(aInfo);
  int part = int(aPart);
  Building b = buildingAt(file, (info >> 7) & 0xffff);
#if defined(COLOR_PASS) || defined(PICKING)
  if (info >> 23 == 1) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
#endif
#ifdef GLASS
  vVeil = aVeil;
#endif
  uint seed = buildingSeed(file);
  Part p = placePart(part, position, aRect, aLedges, b.height, seed);
#ifdef COLOR_PASS
  if (part == PART_MAST && p.halfSize.x > 0.0) {
    // A mast is thinner than a pixel from afar; keep it one pixel wide so it does not crawl.
    vec3 at = vec3(aRect.x + p.center.x, p.local.y - b.sunk, aRect.y + p.center.y);
    float widest = max(p.halfSize.x, 0.55 * uPixelAngle * distance(at, cameraPosition));
    p.local.xz = p.center + position.xz * widest;
  }
#endif
  vec3 world = vec3(aRect.x + p.local.x, max(p.local.y - b.sunk, 0.0), aRect.y + p.local.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(reflected(world), 1.0);
#ifdef PICKING
  vFile = file;
#endif
#ifdef COLOR_PASS
  vWorld = world;
  vLocal = vec3(p.local.x, world.y + b.sunk, p.local.z);
  vNormal = normal;
  vBox = vec4(p.center, p.halfSize);
  vState = vec4(b.lit, b.heat, b.height, b.presence);
  vSpan = vec2(p.bottom, p.top);
  vInfo = ivec4(file, info & 31, (info >> 5) & 3, part);
#endif
}
