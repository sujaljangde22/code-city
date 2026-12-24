/** Shape of a building from its plot, height and seed. Shared by the colour, picking and shadow passes. */
const int PART_UNIT_A = 3;
const int PART_UNIT_B = 4;
const int PART_MAST = 5;

struct Part {
  vec3 local;      // metres from the plot's centre at ground level, as if fully risen
  vec2 halfSize;
  vec2 center;
  float bottom;
  float top;
};

uint buildingSeed(int file) { return pcg(uint(file) * 2654435761u + 13u); }

void tierShape(int tier, vec4 rect, uint seed, out vec2 halfSize, out vec2 center) {
  halfSize = rect.zw;
  center = vec2(0.0);
  for (int i = 1; i <= tier; i++) {
    uint s = pcg(seed + uint(i) * 31u);
    vec2 inset = halfSize * mix(vec2(0.10), vec2(0.24), vec2(hash1(s), hash1(s + 1u)));
    halfSize -= inset;
    center += inset * (vec2(hash1(s + 2u), hash1(s + 3u)) - 0.5) * 1.2;
  }
}

/**
 * `corner` is a unit box corner: x and z in -1..1, y in 0..1. `ledges` are the heights of the two setbacks. They
 * depend on the tallest the file ever was, not on its size now, so they stay put while floors come and go.
 */
Part placePart(int part, vec3 corner, vec4 rect, vec2 ledges, float height, uint seed) {
  Part p;
  float bottom = 0.0, top = 0.0;
  if (part < PART_UNIT_A) {
    bottom = part == 0 ? 0.0 : part == 1 ? ledges.x : ledges.y;
    top = part == 0 ? min(height, ledges.x) : part == 1 ? min(height, ledges.y) : height;
    tierShape(part, rect, seed, p.halfSize, p.center);
  } else {
    int tier = height > ledges.y ? 2 : height > ledges.x ? 1 : 0;
    float base = tier == 0 ? 0.0 : tier == 1 ? ledges.x : ledges.y;
    float grown = smoothstep(0.0, FLOOR_HEIGHT, height - base);
    vec2 roof;
    tierShape(tier, rect, seed, roof, p.center);
    uint s = pcg(seed + uint(part) * 77u);
    bottom = height - PARAPET;
    if (part == PART_MAST) {
      p.halfSize = vec2(0.16);
      top = bottom + (height > 96.0 && hash1(s) < 0.7 ? 5.0 + height * 0.11 : 0.0);
    } else {
      float wanted = part == PART_UNIT_A ? step(2.2, min(roof.x, roof.y)) : step(4.5, min(roof.x, roof.y)) * step(0.35, hash1(s + 5u));
      p.halfSize = roof * (part == PART_UNIT_A ? mix(vec2(0.22), vec2(0.42), vec2(hash1(s), hash1(s + 1u))) : vec2(0.10, 0.14));
      vec2 room = (roof - p.halfSize) * 0.72;
      p.center += room * (2.0 * vec2(hash1(s + 2u), hash1(s + 3u)) - 1.0);
      top = bottom + wanted * grown * (part == PART_UNIT_A ? mix(2.4, 4.4, hash1(s + 4u)) : 2.2);
    }
  }
  if (height <= 0.0 || top <= bottom) { top = bottom; p.halfSize = vec2(0.0); }
  p.bottom = bottom;
  p.top = top;
  p.local = vec3(p.center.x + corner.x * p.halfSize.x, mix(bottom, top, corner.y), p.center.y + corner.z * p.halfSize.y);
  return p;
}
