/**
 * The shapes of buildings. Shared by the colour, picking and shadow passes, which draw them, and by the fire that stands
 * on their roofs. What moves with time is only the height: where tiers end follows from the tallest a file ever was, so
 * terraces stay put while floors come and go on top.
 */

// As in layout/forms.ts.
const int TWIST = 0, FINS = 1, EGG = 2, GARDEN = 3, WAVE = 4, CASCADE = 5, STACK = 6;
const int PODS = 7, DOME = 8, SAUCER = 9, PORTAL = 10, GALLERY = 11, SHELL = 12, SAIL = 13;
// As in formMesh.ts.
const int WALL = 0, LEDGE = 1, RIM = 2, INSIDE = 3, DECK = 4, CORE = 5, MAST = 6, BUSH = 7;

struct Tower {
  int form;
  uint seed;
  vec2 plot;      // half sizes in metres
  float height;   // now
  float floors;   // the most it ever has
  int tiers;      // how many it is stacked from, 0 when it is one piece
};

/** A floor plan: a rectangle with round corners, moved off the middle of the plot and turned. */
struct Plan { vec2 size; float corner; vec2 center; float turn; };

uint buildingSeed(int file) { return pcg(uint(file) * 2654435761u + 13u); }

int tiersOf(int form) {
  if (form == CASCADE || form == GARDEN) return 6;
  return form == STACK || form == PODS || form == GALLERY ? 3 : 0;
}
/** Whether a form closes at its top and has no roof to stand on. */
bool pointed(int form) { return form == DOME || form == EGG || form == SAUCER; }

/** `massing` is the tallest a building ever is and its form. */
Tower towerOf(int file, vec2 plot, vec2 massing, float height) {
  int form = int(massing.y);
  float floors = floor((max(massing.x, height) - PARAPET) / FLOOR_HEIGHT + 0.5);
  return Tower(form, buildingSeed(file), plot, height, floors, tiersOf(form));
}

/** To which side a building leans, turns or steps back. */
float sideOf(Tower t) { return hash1(t.seed + 3u) < 0.5 ? -1.0 : 1.0; }
/** Along the longer side of the plot, -1..1. */
float alongPlot(Tower t, vec2 at) { return t.plot.x > t.plot.y ? at.x / t.plot.x : at.y / t.plot.y; }

/** Height at which tier j - 1 ends and tier j begins. */
float tierEdge(Tower t, int j) {
  if (j <= 0) return 0.0;
  if (j >= t.tiers) return t.height;
  float floors = floor(t.floors * float(j) / float(t.tiers) + 0.5);
  if (t.form == GALLERY) floors = j == 1 ? floor(t.floors * 0.5) : t.floors - (t.floors > 2.5 ? 1.0 : 0.0);  // a pavilion on top
  return min(t.height, floors * FLOOR_HEIGHT);
}

Plan planAt(Tower t, float y, int tier) {
  float up = clamp(y / max(t.height, 0.1), 0.0, 1.0);
  float least = min(t.plot.x, t.plot.y);
  uint s = pcg(t.seed + uint(tier) * 31u + 5u);
  Plan p = Plan(t.plot * 0.94, 0.0, vec2(0.0), 0.0);
  if (t.form == TWIST) {
    p.size = min(t.plot, t.plot.yx * 1.12) * (0.93 - 0.25 * up * sqrt(up));
    p.corner = min(p.size.x, p.size.y) * 0.46;
    p.turn = sideOf(t) * max(y - 2.0 * FLOOR_HEIGHT, 0.0) * 0.0108;
  } else if (t.form == FINS) {
    p.size = t.plot * (0.80 + 0.19 * sin(PI * (0.20 + 0.64 * up)));
    p.corner = min(p.size.x, p.size.y);
  } else if (t.form == EGG) {
    float closing = max(0.0, (up - 0.55) / 0.46);
    p.size = t.plot * (0.80 + 0.20 * sin(PI * min(1.0, 0.12 + 0.62 * up))) * sqrt(max(0.004, 1.0 - pow(closing, 2.4)));
    p.corner = min(p.size.x, p.size.y);
  } else if (t.form == GARDEN) {
    p.size = t.plot * (0.84 + 0.13 * vec2(hash1(s), hash1(s + 1u)));
    p.corner = least * 0.42;
    p.center = (t.plot * 0.97 - p.size) * (2.0 * vec2(hash1(s + 2u), hash1(s + 3u)) - 1.0);
  } else if (t.form == WAVE) {
    p.size = t.plot * 0.92;
    p.corner = min(p.size.x, p.size.y);
  } else if (t.form == CASCADE) {
    float cut = 0.66 * pow(float(tier) / 6.0, 1.15);
    vec2 along = t.plot.x > t.plot.y ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    p.size = t.plot * 0.96 * (1.0 - along * cut);
    p.center = along * t.plot * 0.96 * cut * sideOf(t);
    p.corner = min(least * 0.34, min(p.size.x, p.size.y) * 0.9);
  } else if (t.form == STACK) {
    p.size = t.plot * (tier == 0 ? 0.86 : 0.84);
    p.center = t.plot * 0.14 * (2.0 * vec2(hash1(s), hash1(s + 1u)) - 1.0);
    p.corner = least * 0.05;
  } else if (t.form == PODS) {
    p.size = t.plot * (tier == 1 ? vec2(0.90, 0.76) : vec2(0.78, 0.90));
    p.turn = (hash1(s) - 0.5) * 0.62;
    p.corner = least * 0.34;
  } else if (t.form == DOME) {
    p.size = t.plot * 0.97 * sqrt(max(0.0, 1.0 - pow(up, 2.3)));
    p.corner = min(p.size.x, p.size.y);
  } else if (t.form == SAUCER) {
    float body = smoothstep(0.30, 0.60, up);
    float lid = sqrt(max(0.0, 1.0 - pow(max(0.0, (up - 0.66) / 0.34), 2.0)));
    p.size = t.plot * 0.98 * mix(0.36, 1.0, body) * lid;
    p.corner = min(p.size.x, p.size.y);
  } else if (t.form == PORTAL) {
    float over = max(0.0, (y - t.height + 2.2) / 2.2);
    p.size -= min(1.6, least * 0.3) * (1.0 - sqrt(max(0.0, 1.0 - over * over)));
    p.corner = least * 0.20;
  } else if (t.form == GALLERY) {
    p.size = t.plot * (tier == 2 ? 0.74 : 0.95);
    p.corner = min(p.size.x, p.size.y) * mix(0.22, 0.95, hash1(t.seed + 41u));
  } else if (t.form == SHELL) {
    p.size = t.plot * 0.78;
    p.corner = min(p.size.x, p.size.y) * 0.96;
  } else {  // SAIL
    p.size = t.plot * 0.95;
    p.corner = min(p.size.x, p.size.y) * 0.92;
  }
  return p;
}

vec2 turned(vec2 p, float a) {
  float c = cos(a), s = sin(a);
  return vec2(p.x * c - p.y * s, p.x * s + p.y * c);
}
/** A point of the outline. `ring` is a corner of the rectangle, each -1 or 1, and the direction on its arc. */
vec2 onPlan(Plan p, vec4 ring) { return p.center + turned(ring.xy * (p.size - p.corner) + ring.zw * p.corner, p.turn); }
/** Metres around the outline. */
float around(Plan p) { return 4.0 * (p.size.x + p.size.y - 2.0 * p.corner) + 2.0 * PI * p.corner; }
/** The same as a share of the whole way, 0..1. `place` counts quarters, each an arc and the straight side after it. */
float shareAround(Plan p, float place) {
  vec2 side = 2.0 * (p.size - p.corner);
  float quarter = floor(min(place, 3.999));
  float straight = place >= 4.0 ? 2.0 * (side.x + side.y) : quarter < 0.5 ? 0.0 : quarter < 1.5 ? side.x : quarter < 2.5 ? side.x + side.y : 2.0 * side.x + side.y;
  return (straight + min(place, 4.0) * 0.5 * PI * p.corner) / max(around(p), 0.01);
}

/** How far a balcony swings out, in metres, and how fast that changes around the building. */
vec2 waveAt(Tower t, float share, float y) {
  if (t.form != WAVE) return vec2(0.0);
  float slow = 4.0 * 2.0 * PI * share + y * 0.13, quick = 7.0 * 2.0 * PI * share - y * 0.094;
  return min(t.plot.x, t.plot.y) * vec2(0.052 * sin(slow) + 0.022 * sin(quick), 0.208 * cos(slow) + 0.154 * cos(quick));
}

/** Height of the roof over a point, counted from the middle of the plan: a sail is cut at a slant, a shell is bent. */
float roofAt(Tower t, vec2 at) {
  if (t.form == SAIL) return t.height - min(0.22 * t.height, 15.0) * (0.5 + 0.5 * sideOf(t) * alongPlot(t, at));
  if (t.form == SHELL) return t.height - min(0.42 * t.height, 2.4) * alongPlot(t, at) * alongPlot(t, at);
  return t.height;
}

/** The roof as a plain rectangle, for what burns on it. */
void roofShape(Tower t, out vec2 halfSize, out vec2 center) {
  Plan p = planAt(t, pointed(t.form) ? t.height * 0.80 : t.height, t.tiers - 1);
  halfSize = p.size * mix(1.0, 0.78, clamp(p.corner / max(min(p.size.x, p.size.y), 0.01), 0.0, 1.0));
  center = p.center;
}
