/**
 * The skin of a building. Three things in it mean something: lit windows are recent commits, the colour of the lines of
 * light is the language, and floors that burn belong to a fire. Everything else is architecture.
 */
#include <common>
#include <atmosphere>
#include <light>
#include <leaves>
#include <massing>

uniform vec3 cameraPosition;
uniform float uPixelAngle;
uniform int uHover;
uniform float uClock;
uniform float uInteriors;      // 0 or 1
uniform vec3 uWall[17];        // a hint of colour in the walls, by language
uniform vec3 uLine[17];        // lines of light, by language

in vec3 vWorld;
in vec3 vLocal;
in vec3 vNormal;
in vec3 vWall;
flat in vec4 vPlan;
flat in vec4 vState;
flat in vec3 vTier;
flat in ivec4 vInfo;
flat in ivec2 vForm;
#ifdef GLASS
flat in float vVeil;
#endif

layout(location = 0) out vec4 outColor;

const int ROLE_SELECTED = 1;
const vec3 LAMP = vec3(1.0, 0.66, 0.34);
const vec3 SAND = vec3(0.72, 0.63, 0.52);

/** What a building is like as a whole. */
struct Look {
  int form;
  uint seed;
  float cladding;  // 0..1, which of the materials below it is clad in
  vec3 wall;
  vec3 line;       // light in the colour of its language
  float lit;       // share of lit windows
  float awake;     // how much of the light in halls and on terraces is on
};
/** The light that falls on a point. */
struct Light {
  float shadow;    // share of the main light that arrives
  vec3 sky;
  vec3 all;
};
struct Paint { vec3 color; vec3 glow; };

/** White is the rule; sand, graphite, bronze and blue-grey break it up. */
Look lookOf(int file, int lang, int form) {
  uint seed = buildingSeed(file);
  float c = hash1(seed + 23u);
  vec3 wall = c < 0.62 ? vec3(0.80, 0.81, 0.82) : c < 0.78 ? SAND : c < 0.86 ? vec3(0.105, 0.115, 0.135) : c < 0.94 ? vec3(0.46, 0.29, 0.18) : vec3(0.46, 0.55, 0.64);
  if (form == DOME || form == SAUCER || form == PORTAL) wall = c < 0.8 ? vec3(0.80, 0.80, 0.81) : SAND;
  wall = mix(wall, uWall[lang] * 1.9 + 0.03, 0.16) * (0.90 + 0.18 * hash1(seed + 3u));
  float lit = vState.x * vState.w;
  return Look(form, seed, c, wall, uLine[lang], lit, 0.22 + 0.78 * smoothstep(0.0, 0.30, lit));
}

Light lightOn(vec3 n, bool level, float dist) {
  // A far building is drawn simpler than what cast its shadow, and lies a little inside of that: ask further out.
  float shadow = keyShadow(vWorld + n * dist * 0.001, n);
  float open = level ? 1.0 : mix(0.42, 1.0, smoothstep(0.0, 55.0, vWorld.y));  // less sky is seen from the street
  vec3 sky = (skyRadiance(normalize(n + vec3(0.0, 0.45, 0.0))) * 1.5 + vec3(0.10, 0.14, 0.24)) * (level ? 1.25 : 1.1) * open;
  vec2 outside = vWorld.xz + n.xz * 2.5;
  vec3 street = lampLight(outside, vWorld.y) * (level ? 0.12 : 0.50) + fireLight(outside, vWorld.y) * 0.8;
  return Light(shadow, sky, KEY_LIGHT * max(dot(n, uKeyDir), 0.0) * shadow + sky + street);
}

/** Colour of an electric light. A building leans one way as a whole. */
vec3 lampColor(float h, float lean) {
  float t = clamp(h * 0.45 + lean * 0.62, 0.0, 1.0);
  vec3 warm = vec3(1.0, 0.47, 0.13), soft = vec3(1.0, 0.65, 0.29), cool = vec3(1.0, 0.86, 0.66);
  return t < 0.70 ? mix(warm, soft, t / 0.70) : mix(soft, cool, (t - 0.70) / 0.30);
}

/** Light of one window, or of a block of 2^level windows seen from too far to tell them apart. */
vec3 windowsLit(vec2 cell, float level, float lit, float office, uint seed) {
  float size = exp2(level);
  ivec2 id = ivec2(floor(cell / size));
  uint h = cellHash(seed + uint(level) * 101u, id);
  float lean = hash1(seed / 16u + 5u);
  float share = lit * (0.20 + 0.36 * lit);
  if (level < 0.5) {
    // Offices light up by tenant: a few windows in a row, or a whole floor.
    float run = 2.0 + floor(5.0 * hash1(seed + 9u));
    uint tenant = cellHash(seed + 977u, ivec2(floor((cell.x + 13.0 * hash2(seed, uint(id.y))) / run), id.y));
    float order = mix(unit(h), unit(tenant), step(unit(pcg(h + 7u)), office * 0.85));
    float on = clamp((share - order) * 30.0 + 0.5, 0.0, 1.0) * step(0.004, lit);
    float power = 0.62 + 1.5 * pow(unit(pcg(h + 2u)), 4.0) + 0.55 * office * pow(unit(pcg(tenant + 3u)), 2.0);
    return lampColor(unit(pcg(h + 1u)), lean) * power * on;
  }
  float spread = 2.4 / size;
  return lampColor(0.5, lean) * max(0.0, share * (0.72 + 0.23 * office) * (1.0 + spread * (unit(h) - 0.5) * 2.0));
}

/** What a pane of glass mirrors: the sky, and the outline of the towers across the street. */
vec3 surroundings(vec3 r, float y, float near) {
  vec3 low = skyRadiance(normalize(vec3(r.x, 0.10, r.z))) * vec3(0.60, 0.66, 0.78);
  vec3 c = mix(low, skyRadiance(r), smoothstep(-0.03, 0.10 + 6.0 / (y + 30.0), r.y));
  if (near > 0.02 && r.y < 0.34) {
    float a = atan(r.z, r.x) * 7.0, h = hash1(uint(int(floor(a)) + 64));
    float top = 0.02 + 0.30 * h * h * exp(-y / 160.0);
    float tower = clamp((top - r.y) / max(fwidth(r.y), 1e-3) + 0.5, 0.0, 1.0) * step(abs(fract(a) - 0.5), 0.42);
    c = mix(c, low * 0.62, tower * near);
  }
  return c;
}

/** A room behind the glass: cast the view ray into a box one bay wide. */
vec3 room(vec2 uv, vec3 ray, vec3 size, uint h, vec3 light) {
  vec3 from = vec3(uv, 0.0);
  vec3 dir = ray / size;
  dir += vec3(lessThan(abs(dir), vec3(1e-4))) * 1e-4;
  vec3 t = (step(0.0, dir) - from) / dir;
  float hit = min(t.x, min(t.y, t.z));
  vec3 p = from + dir * hit;
  vec3 paint = mix(vec3(0.62, 0.55, 0.46), vec3(0.50, 0.56, 0.58), unit(pcg(h + 11u)));
  float falloff = 0.35 + 0.9 * exp(-3.0 * length((p - vec3(0.5, 0.96, 0.5)) * vec3(1.0, 0.8, 0.8)));
  if (hit == t.y) {
    if (dir.y > 0.0) {
      float lamp = smoothstep(0.17, 0.10, max(abs(p.x - 0.5), abs(p.z - 0.45) * 0.7));
      return light * mix(paint * 0.9, vec3(3.2), lamp);
    }
    paint *= 0.45;
  } else if (hit == t.z) {
    // Shelves and pictures, as blocks of a darker or lighter tone.
    vec2 g = vec2(p.x * 3.0, p.y * 4.0);
    float block = unit(cellHash(h, ivec2(floor(g))));
    float edge = step(0.12, min(fract(g.x), fract(g.y)));
    paint *= p.y < 0.62 && block > 0.45 ? 1.0 - 0.65 * edge * block : 1.0;
  }
  return light * paint * falloff;
}

/** A thin line of light, `d` metres from its middle, where a pixel covers `px` metres. As bright from afar as from near. */
float beam(float d, float px) {
  float w = max(px, 0.10);
  return min(1.0, 0.20 / w) * (1.0 - smoothstep(0.35 * w, 1.25 * w, abs(d))) + 0.055 * exp(-abs(d) / 1.1);
}
/** How much of a pixel of size `px` lies where `d` is positive. */
float covered(float d, float px) { return clamp(d / px + 0.5, 0.0, 1.0); }

// ---- roofs and terraces ----

Paint roofPaint(Look b, Light light, int surface, float px) {
  if (surface == RIM) return Paint(b.wall * light.all, vec3(0.0));
  if (b.form == SHELL || b.form == SAIL || pointed(b.form)) {
    float across = vLocal.x + vLocal.z;
    float seams = stripes(across * 0.55, 0.04, 1.0, fwidth(across) * 0.55);
    vec3 sheet = b.form == SHELL && b.cladding < 0.7 ? vec3(0.36, 0.215, 0.12) : b.wall * 0.85;
    return Paint(sheet * mix(0.72, 1.0, seams) * light.all, vec3(0.0));
  }
  float use = hash1(b.seed + 83u);  // up to 0.62 a garden, see also onBush() in building.vert.glsl
  float least = min(vPlan.z, vPlan.w);
  float beds = fbm(vLocal.xz * 0.30 + float(vInfo.x % 53) * 7.0);
  float green = smoothstep(0.44, 0.52, beds) * step(use, 0.62) * step(3.0, least);
  vec3 grass = mix(vec3(0.040, 0.070, 0.028), vec3(0.080, 0.095, 0.034), valueNoise(vLocal.xz * 1.6));
  vec2 slabs = vLocal.xz * 0.62, w = max(fwidth(slabs), 1e-4);
  vec3 paving = mix(b.wall, vec3(0.34, 0.33, 0.32), 0.45) * 0.80 * mix(0.80, 1.0, stripes(slabs.x, 0.03, 1.0, w.x) * stripes(slabs.y, 0.03, 1.0, w.y));
  Paint p;
  p.color = mix(paving * (0.85 + 0.2 * valueNoise(vLocal.xz * 0.8)), grass * 1.5, green) * light.all + paving * LAMP * 0.10 * b.awake * (1.0 - green);
  p.glow = vec3(0.0);
  if (surface != DECK) return p;

  vec2 fromMiddle = abs(vLocal.xz - vPlan.xy);
  if (use > 0.62 && use < 0.72 && least > 5.0) {
    // A pool, lit from below.
    vec2 edge = vPlan.zw * vec2(0.46, 0.30) - fromMiddle;
    float water = smoothstep(-px * 0.6, px * 0.6, min(edge.x, edge.y));
    p.color = mix(p.color, vec3(0.02, 0.05, 0.06), water);
    p.glow = vec3(0.03, 0.26, 0.32) * water * (0.35 + 0.8 * valueNoise(vWorld.xz * 0.9 + uClock * 0.25)) * b.awake;
  } else if (use > 0.80 && vState.z > 60.0 && least > 7.0) {
    // A place to land.
    float pen = max(px, 0.3), ring = (1.0 - smoothstep(0.25, 0.25 + pen, abs(length(fromMiddle) - 5.0))) * min(1.0, 0.5 / pen);
    p.color = mix(p.color, vec3(0.5) * light.all, ring);
    p.glow = b.line * ring * 0.35;
  }
  return p;
}

// ---- walls ----

/** How a wall is built. */
struct Skin {
  float slab;     // thickness of the floors as they show outside, in metres
  float depth;    // how far the glass lies behind their edge, in metres
  float planted;  // share of the balconies with plants
  float fin;      // width of upright fins, in bays
};
Skin skinOf(int form, uint seed) {
  float v = hash1(seed + 61u);
  if (form == TWIST) return Skin(0.62, 0.70, 0.0, 0.0);
  if (form == FINS) return Skin(v < 0.6 ? 0.0 : 0.34, 0.60, 0.0, v < 0.6 ? 0.20 : 0.16);
  if (form == EGG) return Skin(0.16, 0.45, 0.0, 0.0);
  if (form == GARDEN) return Skin(0.72, 1.35, 0.62, 0.0);
  if (form == WAVE) return Skin(0.74, 1.35, v < 0.4 ? 0.35 : 0.0, 0.0);
  if (form == CASCADE) return Skin(0.80, 0.90, 0.45, 0.0);
  if (form == STACK) return Skin(0.46, 0.70, v < 0.35 ? 0.3 : 0.0, v > 0.8 ? 0.12 : 0.0);
  if (form == PODS) return Skin(0.26, 0.70, 0.0, 0.0);
  if (form == SAIL) return Skin(0.50, 0.55, 0.0, v < 0.5 ? 0.12 : 0.0);
  if (form == GALLERY && v < 0.35) return Skin(0.76, 1.05, 0.35, 0.0);
  if (form == GALLERY && v < 0.70) return Skin(0.10, 0.60, 0.0, 0.22);
  if (form == GALLERY) return Skin(0.85, 0.40, 0.0, 0.0);
  return Skin(0.2, 0.5, 0.0, 0.0);
}

/** Where on a wall this pixel is, and how much of it the pixel covers. */
struct Spot {
  float u;         // bays along the wall
  float y;         // metres above the ground floor
  float bay;       // metres per bay
  float height;    // of the building
  float below;     // metres from here up to the roof
  float story;     // number of the floor
  float up;        // metres above that floor
  vec2 w;          // size of the pixel in bays and floors
  float py;        // ... and in metres upwards
  float near;      // 1 where floors can be told apart, 0 where they blend into one tone
  vec3 out1;       // level direction out of the wall
  vec3 along;      // and along it
  float inward;    // how straight the eye looks into the wall
  vec2 slip;       // how far the eye's ray moves along (bays) and up (metres) on its way in to the glass
};
Spot spotAt(vec3 n, vec3 view) {
  Spot s;
  s.u = vWall.x;
  s.y = vLocal.y;
  s.bay = max(vWall.y, 0.2);
  s.height = vState.z;
  s.below = vWall.z - s.y;
  s.story = floor(s.y / FLOOR_HEIGHT);
  s.up = s.y - s.story * FLOOR_HEIGHT;
  s.w = max(fwidth(vec2(s.u, s.y / FLOOR_HEIGHT)), 1e-4);
  s.py = s.w.y * FLOOR_HEIGHT;
  s.near = 1.0 - smoothstep(0.10, 0.42, s.w.y);
  s.out1 = normalize(vec3(n.x, 1e-4, n.z));
  s.along = vec3(-s.out1.z, 0.0, s.out1.x);
  s.inward = max(dot(view, s.out1), 0.12);
  s.slip = vec2(0.0);
  return s;
}

/** A wall in two layers: what stands in front, and what lies behind it. */
struct Layers {
  vec3 front;
  vec3 back;
  vec3 shine;     // light that comes out of the back
  float solid;    // share of the pixel that the front covers
  vec3 lines;     // light in front of both
};

/** Panes with rooms behind them, or a tone for all of them from afar. `cell` is the bay and floor that the eye sees through. */
void glaze(Look b, Light light, Skin skin, Spot s, vec3 n, vec3 view, vec2 cell, bool lobby, inout Layers l, out vec3 glass, out vec3 bulbs) {
  float footprint = max(s.w.x, s.w.y), level = max(0.0, log2(footprint * 2.2)), l0 = floor(level);
  float office = b.form == TWIST || b.form == FINS || b.form == EGG || b.form == SAIL ? 0.8 : 0.35;
  uint seed = pcg(b.seed + uint(vForm.y) * 11u) * 16u + (b.seed & 15u);  // by tier, and windowsLit() gets the building's own back
  bulbs = windowsLit(cell, l0, b.lit, office, seed);
  if (level - l0 > 0.004) bulbs = mix(bulbs, windowsLit(cell, l0 + 1.0, b.lit, office, seed), level - l0);
  if (lobby) {
    float shop = mix(0.5, unit(cellHash(b.seed, ivec2(floor(cell.x * 0.5), 3))), s.near);
    bulbs = LAMP * (0.10 + 0.75 * b.awake) * (0.55 + 0.75 * shop) * (0.65 + 0.5 * s.up / FLOOR_HEIGHT);
  }

  // Panes are never quite flat, so each mirrors its own bit of sky.
  uint pane = cellHash(seed + 5u, ivec2(floor(cell)));
  vec2 tilt = (vec2(unit(pane), unit(pcg(pane + 1u))) - 0.5) * 0.030 * clamp(1.0 - footprint, 0.0, 1.0);
  vec3 pn = normalize(n + s.along * tilt.x + vec3(0.0, tilt.y, 0.0));
  vec3 r = reflect(-view, pn);
  float fresnel = 0.42 + 0.58 * pow(1.0 - max(dot(pn, view), 0.0), 5.0);
  vec3 tint = mix(vec3(0.94, 0.98, 1.0), uWall[vInfo.y] * 1.6 + 0.5, 0.35);
  glass = surroundings(r, vWorld.y, s.near) * fresnel * tint * mix(1.0, 0.82, s.near * smoothstep(0.0, 0.6, skin.depth));
  glass += light.all * vec3(0.042, 0.048, 0.056) + KEY_LIGHT * light.shadow * pow(max(dot(r, uKeyDir), 0.0), 700.0) * 3.0;

  // Lamps hang from the ceiling, so a room is brightest at the top.
  l.shine = bulbs * 1.15 * mix(1.0, 0.62 + 0.76 * smoothstep(skin.slab / FLOOR_HEIGHT, 1.0, fract(cell.y)), s.near);
  float bayPixels = 1.0 / footprint;
  if (uInteriors > 0.5 && bayPixels > 26.0 && b.form != DOME) {
    vec3 ray = vec3(-dot(view, s.along), -view.y, dot(view, s.out1));
    uint h = cellHash(seed, ivec2(floor(cell)));
    vec3 inside = room(fract(cell), ray, vec3(s.bay, FLOOR_HEIGHT, 4.6), h, max(bulbs, vec3(0.006, 0.008, 0.01)) * 1.5);
    float drawn = lobby ? 0.0 : step(unit(pcg(h + 21u)), 0.35);  // some people close the blinds
    inside = mix(inside, bulbs * 0.55 * (0.8 + 0.2 * stripes(fract(cell.y) * 22.0, 0.0, 0.7, s.w.y * 22.0)), drawn);
    l.shine = mix(l.shine, inside, smoothstep(26.0, 60.0, bayPixels));
  }
  float frame = mix(0.95, stripes(cell.x, 0.025, 0.975, s.w.x), s.near);
  if (skin.slab < 0.12 && !lobby) frame *= mix(0.93, stripes(cell.y, 0.07, 1.0, s.w.y), s.near);
  l.back = mix(vec3(0.02), glass, frame);
  l.shine *= frame;
}

/** Upright fins, standing out as far as the glass lies back. One sees their sides at a slant. */
void addFins(Light light, Skin skin, Spot s, vec3 clad, vec3 bulbs, inout Layers l) {
  bool fromRight = s.slip.x > 0.0;
  vec3 facing = fromRight ? -s.along : s.along;
  float seen = min(abs(s.slip.x), 0.98 - skin.fin), front = stripes(s.u, 0.0, skin.fin, s.w.x);
  float both = stripes(fromRight ? s.u + seen : s.u, 0.0, skin.fin + seen, s.w.x);
  float side = clamp((both - front) / max(1.0 - front, 0.02), 0.0, 1.0);
  vec3 flank = clad * (KEY_LIGHT * max(dot(facing, uKeyDir), 0.0) * light.shadow * 0.7 + light.sky * 0.55 + bulbs * 0.22);
  l.back = mix(l.back, flank, side);
  l.shine *= 1.0 - side;
  l.solid = max(l.solid, front);
}

/** Beds of plants on the balconies, that hang over their edge and grow in front of the glass. */
void addPlants(Light light, Skin skin, Spot s, inout Layers l) {
  float along = s.u * s.bay;
  float bed = smoothstep(1.0 - skin.planted - 0.08, 1.0 - skin.planted + 0.08, valueNoise(vec2(along * 0.20, s.story * 5.3 + float(vInfo.x % 37))) * 0.9 + 0.05);
  float tall = 0.25 + 1.05 * valueNoise(vec2(along * 1.7, s.story * 11.0 + 3.0));
  float grown = covered(skin.slab + tall - s.up, s.py) * covered(s.up - skin.slab + 0.25, s.py);
  float cover = bed * mix(0.26, grown, s.near);
  vec3 leaf = mix(vec3(0.034, 0.062, 0.026), vec3(0.070, 0.088, 0.032), valueNoise(vec2(along, s.y) * 2.6)) * (0.65 + 0.7 * valueNoise(vec2(along, s.y) * 6.0));
  l.front = mix(l.front, leaf * light.all * 1.7, cover * s.near);
  l.back = mix(l.back, leaf * light.all * 1.7, cover);
  l.shine *= 1.0 - cover;
}

/** The net of beams around an egg or a dome. */
float lattice(Spot s, float pitch) {
  float a = s.u * 0.5 + s.y / pitch, b = s.u * 0.5 - s.y / pitch;
  return max(stripes(a, 0.0, 0.075, fwidth(a)), stripes(b, 0.0, 0.075, fwidth(b)));
}

/** A greenhouse: planting below, points of light between the leaves. */
void asDome(Look b, Spot s, vec3 glass, inout Layers l) {
  vec2 at = vec2((s.u + s.slip.x * 3.0) * s.bay * 0.42, s.y * 0.55 - s.slip.y * 0.4);
  float high = s.y / s.height;
  float leaves = smoothstep(0.30, 0.62, fbm(at) + 0.30 - 0.62 * high);
  vec3 plants = mix(vec3(0.04, 0.035, 0.03), vec3(0.055, 0.085, 0.030) * (0.6 + valueNoise(at * 3.0)), leaves);
  float bulb = smoothstep(0.90, 0.97, valueNoise(at * 2.1 + 9.0)) * s.near;
  l.back = glass * 0.75;
  l.shine = LAMP * (plants * 6.5 + bulb * 1.8 + 0.34 * (1.0 - high)) * (0.35 + 0.65 * b.awake);
  l.solid = max(lattice(s, 5.0), covered(0.7 - s.y, s.py));
}

/** A slab with bands of windows and one great round opening through its broad sides. */
void asPortal(Look b, Light light, Spot s, vec3 view, vec3 clad, vec3 glass, vec3 bulbs, inout Layers l) {
  l.solid = 1.0 - stripes(s.y / FLOOR_HEIGHT, 0.30, 0.80, s.w.y) * step(0.5, s.story) * (1.0 - smoothstep(s.height - 2.6, s.height - 2.2, s.y));
  bool broad = (hash1(b.seed + 5u) < 0.5 ? abs(s.out1.x) : abs(s.out1.z)) > 0.8;
  if (!broad) return;
  vec2 radius = vec2((abs(s.out1.x) > abs(s.out1.z) ? vPlan.w : vPlan.z) * 0.60, s.height * 0.29);
  float metres = 0.5 * (radius.x + radius.y);
  vec2 here = vec2(dot(vLocal.xz - vPlan.xy, s.along.xz), s.y - s.height * 0.56) / radius;
  vec2 behind = here - vec2(dot(view, s.along), view.y) / radius * 2.6 / s.inward;  // on the glass, 2.6 m further in
  float ring = length(here), window = covered((1.0 - length(behind)) * metres, s.py);
  vec3 tube = clad * (light.all * 0.45 + b.line * 0.55 * b.awake * exp(-2.0 * (1.0 - ring)));
  l.solid = 1.0 - covered((1.0 - ring) * metres, s.py);
  l.back = mix(tube, glass * 0.8, window);
  l.shine = mix(bulbs, LAMP * 0.55 * b.awake, 0.5) * window * stripes(behind.x * 2.0, 0.04, 0.96, s.w.x);
  l.lines = b.line * beam((ring - 1.0) * metres, s.py) * 2.4 * (0.35 + 0.65 * b.awake);
  bool door = abs(here.x) < 0.55 && s.y > 0.3 && s.y < 3.0;
  if (door) l = Layers(l.front, vec3(0.02), LAMP * 0.9 * b.awake, l.solid < 0.5 ? l.solid : 0.0, l.lines);
}

/** A disc on a stem, with one band of windows around it between two lines of light. */
void asSaucer(Look b, Spot s, vec3 n, vec3 glass, vec3 bulbs, inout Layers l) {
  float up = s.y / s.height;
  float stem = 1.0 - covered((up - 0.30) * s.height, s.py);
  l.solid = 1.0 - covered((up - 0.50) * s.height, s.py) * covered((0.69 - up) * s.height, s.py);
  l.back = glass;
  l.shine = bulbs * mix(0.95, stripes(s.u + s.slip.x * s.near, 0.025, 0.975, s.w.x), s.near) + LAMP * 0.25 * b.awake;
  l.front = mix(l.front * (n.y < 0.0 ? 0.8 : 1.0), b.wall * LAMP * 0.7 * b.awake + l.front * 0.5, stem);
  l.lines = b.line * (beam((up - 0.485) * s.height, s.py) + beam((up - 0.705) * s.height, s.py)) * 2.2 * (0.35 + 0.65 * b.awake);
}

/** Lines of light in the colour of the language. Every form has some, most of them along the roof. */
float linesOn(Look b, Spot s, bool framed) {
  float chance = hash1(b.seed + 71u), roof = beam(s.below - 0.25, s.py);
  if (b.form == PORTAL || b.form == SAUCER) return 0.0;  // they have their own
  if (b.form == DOME) return 1.3 * beam(s.y - 0.80, s.py);
  if (b.form == SHELL) return 1.2 * beam(s.below - 0.10, s.py);
  if (b.form == EGG) {
    float floors = s.height / FLOOR_HEIGHT;
    return beam(s.y - FLOOR_HEIGHT * floor(floors * 0.34), s.py) + beam(s.y - FLOOR_HEIGHT * floor(floors * 0.66), s.py) + 1.5 * beam(s.height * 0.988 - s.y, s.py);
  }
  if (b.form == TWIST || b.form == SAIL || b.form == FINS) return max(roof, 1.4 * beam(s.below - 0.22, s.py));
  if (b.form == WAVE) {
    float every = 4.0 * FLOOR_HEIGHT, off = s.y - every * floor(s.y / every + 0.5);
    return max(roof, (s.y > 6.0 && chance < 0.4 ? beam(off - 0.23, s.py) : 0.0) + beam(s.below - 0.3, s.py));
  }
  if (framed && (chance < 0.35 || vForm.y == 2 && hash1(b.seed + 72u) < 0.5)) return max(roof, beam(vTier.y - s.y - 0.22, s.py));
  return roof;
}

Paint wallPaint(Look b, Light light, vec3 n, vec3 view) {
  Spot s = spotAt(n, view);
  Skin skin = skinOf(b.form, b.seed);
  bool framed = b.form == STACK || b.form == PODS;
  bool lobby = b.form == SHELL || s.story < 0.5 && b.form != DOME && b.form != SAUCER && b.form != PORTAL && s.height > 5.0;
  if (b.form == GALLERY && vForm.y == 2 && s.height > 9.0) skin = Skin(0.12, 0.5, 0.0, 0.0);  // the pavilion on top
  else if (lobby) skin = Skin(0.0, 1.0, 0.0, 0.0);

  // Where the eye's ray goes once it is past the edge of the floor slab: onto the balcony, its ceiling or the glass.
  s.slip = vec2(clamp(-dot(view, s.along) * skin.depth / s.inward / s.bay, -0.95, 0.95), clamp(-view.y * skin.depth / s.inward, -6.0, 6.0));
  float rise = abs(s.slip.y), space = s.slip.y < 0.0 ? s.up - skin.slab : FLOOR_HEIGHT - s.up;
  float onBoard = mix(clamp(rise / (FLOOR_HEIGHT - skin.slab), 0.0, 1.0), covered(rise - space, s.py), s.near);
  float deep = clamp(space / max(rise, 1e-3), 0.0, 1.0);  // how far in it gets there, 1 = at the glass
  vec2 cell = vec2(s.u + s.slip.x * s.near, s.story + clamp((s.up + s.slip.y * s.near) / FLOOR_HEIGHT, skin.slab / FLOOR_HEIGHT + 0.01, 0.99));

  Layers l;
  vec3 glass, bulbs;
  glaze(b, light, skin, s, n, view, cell, lobby, l, glass, bulbs);
  if (b.form != DOME && b.form != EGG) {
    vec3 fromAbove = KEY_LIGHT * light.shadow * max(uKeyDir.y, 0.0) + light.sky;
    vec3 board = s.slip.y < 0.0
      ? b.wall * (0.75 * fromAbove * mix(0.95, 0.40, deep) + bulbs * 0.16 * mix(0.35, 1.0, deep))
      : b.wall * (0.42 * light.all * mix(0.8, 0.4, deep) + bulbs * 0.30 * mix(0.35, 1.0, deep));
    l.back = mix(l.back, board, onBoard);
    l.shine *= 1.0 - onBoard;
  }
  float joints = mix(1.0, 0.86 + 0.14 * stripes(s.u * 0.5, 0.012, 1.0, s.w.x * 0.5), s.near);
  vec3 clad = b.wall * joints * (0.95 + 0.08 * valueNoise(vec2(s.u * 0.7, s.y * 0.09)));
  l.front = clad * light.all;
  l.solid = skin.slab > 0.0 ? stripes(s.y / FLOOR_HEIGHT, 0.0, skin.slab / FLOOR_HEIGHT, s.w.y) : 0.0;
  l.lines = vec3(0.0);

  if (skin.fin > 0.0) addFins(light, skin, s, clad, bulbs, l);
  if (lobby) {
    float head = b.form == SHELL ? 0.0 : smoothstep(-0.5 * s.py, 0.5 * s.py, s.up - FLOOR_HEIGHT + 0.5);
    l.solid = max(stripes(s.u * 0.5, 0.0, 0.10, s.w.x * 0.5), head);  // columns, and the beam on them
  } else if (framed) {
    // Every box has a frame around it, and piers.
    float bands = max(smoothstep(0.5 * s.py, -0.5 * s.py, vTier.y - s.y - 0.60), smoothstep(0.5 * s.py, -0.5 * s.py, s.y - vTier.x - 0.45));
    float run = b.form == PODS ? 2.0 : 3.0;
    l.solid = max(l.solid, max(bands, stripes(s.u / run, 0.0, b.form == PODS ? 0.16 : 0.06, s.w.x / run)));
  }
  if (skin.planted > 0.0) addPlants(light, skin, s, l);
  if (skin.depth > 0.8 && !lobby) {
    float railing = stripes(s.y / FLOOR_HEIGHT, (skin.slab + 1.02) / FLOOR_HEIGHT, (skin.slab + 1.09) / FLOOR_HEIGHT, s.w.y);
    l.back = mix(l.back, clad * light.all * 0.8, s.near * railing);
  }
  if (b.form == EGG) l.solid = max(l.solid * 0.6, lattice(s, 12.8));
  else if (b.form == DOME) asDome(b, s, glass, l);
  else if (b.form == PORTAL) asPortal(b, light, s, view, clad, glass, bulbs, l);
  else if (b.form == SAUCER) asSaucer(b, s, n, glass, bulbs, l);
  // The parapet above the last floor is solid.
  if (!pointed(b.form) && b.form != SHELL) l.solid = max(l.solid, covered(PARAPET - s.below, s.py));

  Paint p = Paint(mix(l.back, l.front, l.solid), l.lines + l.shine * (1.0 - l.solid));
  float lines = linesOn(b, s, framed);
  if (b.form == TWIST) {
    // Four ribs that climb with the turn, each with a line of light beside it.
    float quarter = s.u / vTier.z * 4.0 - 0.5, off = (quarter - floor(quarter + 0.5)) * vTier.z * 0.25 * s.bay, wx = max(s.w.x * s.bay, 0.02);
    float rib = covered(0.42 - abs(off), wx) * step(3.2, s.y);
    p.color = mix(p.color, b.wall * light.all * 1.05, rib);
    p.glow *= 1.0 - rib;
    lines += beam(off - 0.50, wx) * step(3.2, s.y) * 0.8;
  }
  p.glow += b.line * lines * 1.6 * (0.40 + 0.60 * b.awake);
  return p;
}

/** Everything but walls, roofs and terraces. */
Paint partPaint(Look b, Light light, int surface, vec3 n) {
  if (surface == BUSH) {
    vec3 leaf = mix(vec3(0.030, 0.056, 0.024), vec3(0.062, 0.078, 0.028), hash1(b.seed + uint(int(vPlan.x) + 9)));
    return Paint(leaf * tufts(vWorld, n) * (light.all * 1.5 + LAMP * 0.25 * b.awake) * mix(0.55, 1.1, n.y * 0.5 + 0.5), vec3(0.0));
  }
  if (surface == MAST) {
    // The warning light for aircraft is at its tip, see onMast() in building.vert.glsl.
    float up = clamp((vLocal.y - vState.z) / (4.0 + vState.z * 0.08), 0.0, 1.0);
    return Paint(b.wall * light.all, vec3(3.2, 0.16, 0.08) * smoothstep(0.93, 0.96, up) * (0.55 + 0.45 * sin(uClock * 1.7 + float(vInfo.x))));
  }
  return Paint(mix(b.wall, vec3(0.4), 0.3) * 0.75 * light.all, vec3(0.0));  // the lifts, and the inside of the parapet
}

void main() {
  int file = vInfo.x, role = vInfo.z, surface = vInfo.w;
  vec3 toCamera = cameraPosition - vWorld;
  float dist = length(toCamera), px = dist * uPixelAngle;
  vec3 view = toCamera / dist;
  vec3 n = normalize(vNormal);
  if (surface == LEDGE && view.y < 0.0) n = -n;
  bool level = surface == LEDGE || surface == RIM || surface == DECK;

  Look b = lookOf(file, vInfo.y, vForm.x);
  Light light = lightOn(n, level, dist);
  Paint p;
  if (surface == WALL) p = wallPaint(b, light, n, view);
  else if (!level) p = partPaint(b, light, surface, n);
  else if (n.y > 0.0) p = roofPaint(b, light, surface, px);
  else p = Paint(b.wall * (light.all * 0.45 + LAMP * 0.30 * b.awake), vec3(0.0));  // lamps below a floor that juts out

  if (vState.y > 0.0 && surface == WALL) {
    // The floors under a fire burn behind their windows, the top one most.
    float below = (vState.z - vLocal.y) / FLOOR_HEIGHT;
    float flicker = 0.65 + 0.7 * valueNoise(vec2(dot(vLocal.xz, vec2(0.45)) + float(file), uClock * 3.1 - vLocal.y * 0.5));
    p.glow = mix(p.glow, vec3(2.3, 0.62, 0.10) * flicker * min(luminance(p.glow) * 2.0 + 0.10, 1.2), vState.y * (1.0 - smoothstep(0.8, 3.2, below)));
  }
  // A burning building is black with soot towards the top.
  vec3 color = p.color * (1.0 - 0.55 * vState.y * smoothstep(0.3, 1.0, vLocal.y / max(vState.z, 1.0))) + p.glow;

  // The selected building is floodlit from the pavement, like a monument.
  if (role == ROLE_SELECTED) color += (0.10 + 0.28 * b.wall) * vec3(1.0, 0.82, 0.58) * uFocus * (level ? 0.25 : 0.20 + exp(-vWorld.y / (6.0 + 0.4 * vState.z)));
  if (role == 0) color = receded(color, uFocus);
#ifdef GLASS
  bool outlined = true;
#else
  bool outlined = file == uHover || role != 0;
#endif
  float alpha = 1.0;
  if (outlined) {
    // Where the wall turns away from the eye, and along the roof.
    float turning = smoothstep(0.72, 0.95, 1.0 - abs(dot(n, view)));
    float outline = surface == WALL ? max(turning, 1.0 - smoothstep(px, 2.2 * px, vWall.z - vLocal.y)) : surface == RIM ? 1.0 : 0.0;
#ifdef GLASS
    color = mix(color, vec3(0.07, 0.11, 0.115), vVeil * 0.8);
    alpha = mix(1.0, 0.06 + 0.34 * outline, vVeil);
#else
    float strength = file == uHover ? 1.0 : (role == ROLE_SELECTED ? 1.0 : 0.35) * uFocus;
    color += (vec3(0.55, 0.62, 0.60) * outline + b.wall * 0.05) * strength;
#endif
  }
  outColor = vec4(applyFog(color, cameraPosition, vWorld), alpha);
}
