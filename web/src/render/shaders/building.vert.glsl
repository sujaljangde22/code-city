#include <common>
#include <state>
#include <massing>

uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;

// One mesh for every form, see formMesh.ts.
in vec4 aRing;      // walls and roof: a corner of the plan and the direction on its arc. Others: a point of a unit box or ball
in vec4 aSpot;      // share of the height, or 1 + ring of the parapet; middle of its row; surface; quarters around, or number
in vec4 aRect;      // plot centre x, z and half sizes
in vec2 aMassing;   // the tallest it ever is, form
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
out vec3 vLocal;            // metres from the middle of the plot, with y counted from the building's own ground floor
out vec3 vNormal;
out vec3 vWall;             // bays along the wall, metres per bay, height of the roof above this point
flat out vec4 vPlan;        // centre x, z and half sizes of this floor
flat out vec4 vState;       // lit, heat, height, presence
flat out vec3 vTier;        // bottom and top of this tier, bays around
flat out ivec4 vInfo;       // file, language, role, surface
flat out ivec2 vForm;       // form, tier
#endif

/** Where a vertex goes: metres from the middle of the plot, as if fully risen. */
struct Placed {
  vec3 local;
  vec3 normal;
  float share;   // of the way around the plan
  float roof;    // height of the roof above it
};

/** Rows of a stacked tower end where its tiers do, and those of a pointed one lie closer where it bends most. */
float rowHeight(Tower t, float up) {
  if (t.tiers == 0) return t.height * (pointed(t.form) ? 1.0 - pow(1.0 - up, 1.7) : up);
  float at = up * float(t.tiers);
  int below = int(at + 0.001);
  return mix(tierEdge(t, below), tierEdge(t, min(below + 1, t.tiers)), clamp(at - float(below), 0.0, 1.0));
}

const float RIM_WIDTH = 0.32;
const float EAVES = 1.1;     // a shell's roof reaches out over its walls ...
const float THICK = 0.38;    // ... and is this thick

/** Walls, terraces and the roof with its parapet. `plan` becomes that of the ring. */
Placed onSkin(Tower t, int surface, int tier, float y, inout Plan plan) {
  vec2 outward = turned(aRing.zw, plan.turn);
  float ring = max(aSpot.x - 1.0, 0.0);  // of the parapet: 0 its outer edge, 1 its inner edge, 2 its foot
  float share = shareAround(plan, aSpot.w);
  if (ring > 0.5 && !pointed(t.form)) {
    float inset = t.form == SHELL ? -EAVES : RIM_WIDTH;
    plan.size -= inset;
    plan.corner = max(plan.corner - inset, 0.02);
  }
  bool middle = surface == DECK && aRing.xy == vec2(0.0);
  vec2 at = middle ? plan.center : onPlan(plan, aRing) + outward * waveAt(t, share, y).x;

  float roof = roofAt(t, at - plan.center);
  y = min(y, roof);
  if (t.form == SHELL) {
    if (surface >= RIM && ring < 1.5) y -= THICK;
    if (surface == WALL || surface == RIM && ring < 0.5) {
      // The roof is a fan of flat pieces from its middle to the eaves. The wall ends just below them.
      vec2 way = at - plan.center;
      float reach = length(way), over = (reach + EAVES) / max(reach, 0.1);
      roof = t.height - (t.height - roofAt(t, way * over)) / over;
      y = min(y, roof - THICK - 0.02);
    }
  } else if (ring > 1.5 && !pointed(t.form)) y -= PARAPET;

  vec3 normal = vec3(0.0, 1.0, 0.0);
  if (surface == INSIDE) normal = vec3(-outward.x, 0.0, -outward.y);
  else if (surface == WALL && t.tiers > 0) normal = vec3(outward.x, 0.0, outward.y);
  else if (surface == WALL) {
    // Walls that lean, bulge or twist: across the way around and the way up.
    float d = max(0.6, t.height * 0.012);
    float above = min(y + d, t.height), below = max(y - d, 0.0);
    vec2 climb = onPlan(planAt(t, above, tier), aRing) - onPlan(planAt(t, below, tier), aRing);
    vec3 along = vec3(-outward.y, 0.0, outward.x);
    normal = normalize(cross(vec3(climb.x, above - below, climb.y), along));
    if (t.form == WAVE) normal = normalize(normal - along * waveAt(t, share, y).y * 2.0 * PI / around(plan));
  }
  return Placed(vec3(at.x, y, at.y), normal, share, roof);
}

/** What stands on a roof is folded into a point where it is not wanted. */
Placed onRoof(Tower t, bool wanted, vec3 local, vec3 normal) {
  return Placed(wanted ? local : vec3(0.0, t.height - PARAPET, 0.0), normal, 0.0, t.height);
}
bool hasDeck(Tower t) { return !pointed(t.form) && t.form != SAIL && t.form != SHELL; }

/** The housing of the lifts. */
Placed onCore(Tower t, Plan plan) {
  vec2 size = plan.size * vec2(0.26, 0.22);
  vec2 at = plan.center + plan.size * 0.34 * (2.0 * vec2(hash1(t.seed + 81u), hash1(t.seed + 82u)) - 1.0);
  float face = aRing.w;
  vec3 normal = face > 3.5 ? vec3(0.0, 1.0, 0.0) : face < 1.5 ? vec3(1.0 - 2.0 * face, 0.0, 0.0) : vec3(0.0, 0.0, 5.0 - 2.0 * face);
  bool wanted = hasDeck(t) && t.height > 20.0 && min(t.plot.x, t.plot.y) > 4.0;
  return onRoof(t, wanted, vec3(at.x + aRing.x * size.x, t.height - PARAPET + aRing.y * 2.7, at.y + aRing.z * size.y), normal);
}

Placed onMast(Tower t, Plan plan, float sunk) {
  bool wanted = t.height > 96.0 && (t.form == TWIST || t.form == EGG || t.form == FINS);
  vec3 local = vec3(plan.center.x, mix(t.height - 1.0, t.height * 1.08 + 4.0, aRing.y), plan.center.y);
  float thick = 0.42 * (1.0 - 0.75 * aRing.y);
#ifdef COLOR_PASS
  // From afar a mast is thinner than a pixel. Keep it about that wide, so that it does not crawl.
  thick = max(thick, 0.55 * uPixelAngle * distance(vec3(aRect.x, -sunk, aRect.y) + local, cameraPosition));
#endif
  local.xz += aRing.xz * thick;
  return onRoof(t, wanted, local, normalize(vec3(aRing.x, 0.0, aRing.z)));
}

/** Bushes and small trees: along the terraces of a cascade, and on the roofs of others. */
Placed onBush(Tower t, Plan plan, float heat) {
  int number = int(aSpot.w);
  uint s = pcg(t.seed + uint(number) * 53u + 11u);
  float least = min(t.plot.x, t.plot.y);
  float size = min(mix(0.75, 1.7, hash1(s)), least * 0.26);
  float foot = t.height - PARAPET;
  vec2 at = plan.center + plan.size * 0.68 * (2.0 * vec2(hash1(s + 1u), hash1(s + 2u)) - 1.0);
  bool wanted = hasDeck(t) && least > 2.6 && t.height > 6.0 && hash1(t.seed + 83u) < 0.62;
  if (t.form == CASCADE) {
    int j = 1 + number % 5;
    foot = tierEdge(t, j);
    Plan under = planAt(t, foot, j - 1), over = planAt(t, foot, j);
    // The terrace is between the front of the tier below and that of the one above.
    vec2 along = t.plot.x > t.plot.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec2 front = under.center - along * sideOf(t) * under.size, back = over.center - along * sideOf(t) * over.size;
    size = min(size, abs(dot(front - back, along)) * 0.42);
    at = mix(front, back, 0.42) * along + (1.0 - along) * t.plot * (2.0 * hash1(s + 1u) - 1.0) * 0.72;
    wanted = foot > 1.0 && foot < t.height - 1.0;
  } else if ((t.form == STACK || t.form == GALLERY) && number % 2 == 0 && t.height > 9.0) {
    // On the ledge that the top tier leaves free.
    foot = tierEdge(t, 2);
    Plan under = planAt(t, foot, 1);
    float way = hash1(s + 3u) * 4.0, side = floor(way), sideways = (2.0 * fract(way) - 1.0) * 0.7;
    at = under.center + (under.size - size * 0.8) * (side < 1.0 ? vec2(1.0, sideways) : side < 2.0 ? vec2(-1.0, sideways) : side < 3.0 ? vec2(sideways, 1.0) : vec2(sideways, -1.0));
  }
  float lump = 0.86 + 0.3 * hash1(s + uint(int(aRing.x * 5.0 + 6.0) * 7 + int(aRing.z * 5.0 + 6.0)));
  vec3 local = vec3(at.x, foot, at.y) + vec3(aRing.x, 0.95 * aRing.y + 0.75, aRing.z) * size * lump;
  return onRoof(t, wanted && heat < 0.02, local, normalize(aRing.xyz + vec3(0.0, 0.25, 0.0)));
}

/** Rows of windows are never cut at the seam, and an even number of them lets details repeat every other bay. */
float baysAround(Tower t) {
  float wide = t.form == EGG || t.form == DOME ? 2.6 : t.form == PORTAL ? 3.0 : 2.4;  // metres
  return max(4.0, 2.0 * floor(around(planAt(t, 0.0, 0)) / (2.0 * wide) + 0.5));
}

void main() {
  int file = int(aFile), info = int(aInfo), surface = int(aSpot.z);
  Building b = buildingAt(file, (info >> 7) & 0xffff);
  bool gone = b.height <= 0.0;
#if defined(COLOR_PASS) || defined(PICKING)
  gone = gone || info >> 23 == 1;
#endif
  if (gone) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }

  Tower t = towerOf(file, aRect.zw, aMassing, b.height);
  int tier = int(aSpot.y * float(t.tiers));
  float y = rowHeight(t, min(aSpot.x, 1.0));
  Plan plan = planAt(t, y, tier);
  Placed p;
  if (surface <= DECK) p = onSkin(t, surface, tier, y, plan);
  else if (surface == CORE) p = onCore(t, plan);
  else if (surface == MAST) p = onMast(t, plan, b.sunk);
  else p = onBush(t, plan, b.heat);
  vec3 world = vec3(aRect.x + p.local.x, max(p.local.y - b.sunk, 0.0), aRect.y + p.local.z);
  gl_Position = projectionMatrix * viewMatrix * vec4(reflected(world), 1.0);
#ifdef PICKING
  vFile = file;
#endif
#ifdef COLOR_PASS
#ifdef GLASS
  vVeil = aVeil;
#endif
  float bays = baysAround(t);
  vWorld = world;
  vLocal = vec3(p.local.x, world.y + b.sunk, p.local.z);
  vNormal = p.normal;
  vWall = vec3(p.share * bays, around(plan) / bays, p.roof);
  vPlan = vec4(plan.center, plan.size);
  vState = vec4(b.lit, b.heat, b.height, b.presence);
  vTier = vec3(tierEdge(t, tier), t.tiers > 0 ? tierEdge(t, tier + 1) : t.height, bays);
  vInfo = ivec4(file, info & 31, (info >> 5) & 3, surface);
  vForm = ivec2(t.form, tier);
#endif
}
