#include <common>
#include <atmosphere>
#include <light>

uniform vec3 cameraPosition;
uniform float uPixelAngle;
uniform int uHover;
uniform float uClock;
uniform float uInteriors;      // 0 or 1
uniform vec3 uWall[17];        // facade colour by language
uniform vec4 uFacade[17];      // bay width in metres, window width and height as shares of the bay and floor, glassiness

in vec3 vWorld;
in vec3 vLocal;
flat in vec3 vNormal;
flat in vec4 vBox;
flat in vec4 vState;
flat in vec2 vSpan;
flat in ivec4 vInfo;
#ifdef GLASS
flat in float vVeil;
#endif

layout(location = 0) out vec4 outColor;

const int ROLE_SELECTED = 1;

/** Colour of an electric light: mostly warm, some neutral, few cool. Buildings lean one way as a whole. */
vec3 lampColor(float h, float lean) {
  float t = clamp(h * 0.75 + lean * 0.45, 0.0, 1.0);
  vec3 warm = vec3(1.0, 0.46, 0.13), soft = vec3(1.0, 0.64, 0.30), cool = vec3(0.70, 0.88, 1.0);
  return t < 0.72 ? mix(warm, soft, t / 0.72) : mix(soft, cool, (t - 0.72) / 0.28 * 0.8);
}

/** Light of one window, or of a block of 2^level windows seen from too far to tell them apart. */
vec3 windowsLit(vec2 cell, float level, float lit, float office, uint seed) {
  float size = exp2(level);
  ivec2 id = ivec2(floor(cell / size));
  uint h = cellHash(seed + uint(level) * 101u, id);
  float lean = hash1(seed + 5u);
  if (level < 0.5) {
    float whole = hash2(seed, uint(id.y) + 977u);
    float order = mix(unit(h), whole, office * 0.65);
    float on = clamp((lit - order) * 30.0 + 0.5, 0.0, 1.0) * step(0.004, lit);
    return lampColor(unit(pcg(h + 1u)), lean) * (0.28 + 1.45 * pow(unit(pcg(h + 2u)), 1.6)) * 1.12 * on;
  }
  float spread = 1.5 / size;
  return lampColor(0.5, lean) * max(0.0, lit * (1.0 + spread * (unit(h) - 0.5) * 2.0));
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

void main() {
  int file = vInfo.x, lang = vInfo.y, role = vInfo.z, part = vInfo.w;
  uint seed = pcg(uint(file) * 2654435761u + 13u);
  vec3 toCamera = cameraPosition - vWorld;
  float dist = length(toCamera);
  vec3 view = toCamera / dist;
  vec3 n = vNormal;
  bool roof = n.y > 0.5;

  vec4 style = uFacade[lang];
  float tone = 0.78 + 0.44 * hash1(seed + 3u);
  vec3 wall = uWall[lang] * tone;

  float shadow = moonShadow(vWorld, n);
  float moon = max(dot(n, uMoonDir), 0.0) * shadow;
  float open = roof ? 1.0 : mix(0.45, 1.0, smoothstep(0.0, 40.0, vWorld.y));
  vec3 sky = skyRadiance(normalize(n + vec3(0.0, 0.35, 0.0))) * 3.4 * open;
  vec2 outside = vWorld.xz + n.xz * 2.5;
  vec3 street = lampLight(outside, vWorld.y) * (roof ? 0.15 : 0.8) + fireLight(outside, vWorld.y) * (roof ? 1.1 : 0.8);
  vec3 incoming = MOONLIGHT * moon + sky + street;

  vec3 color;
  vec3 glow = vec3(0.0);
  vec2 inPart = vLocal.xz - vBox.xy;
  if (roof || part >= 3) {
    vec2 edge = vBox.zw - abs(inPart);
    float rim = min(edge.x, edge.y);
    float pixel = dist * uPixelAngle;
    vec3 deck = mix(vec3(0.10, 0.105, 0.11), wall, 0.42) * (0.75 + 0.35 * fbm(vWorld.xz * 0.35 + float(file)));
    if (part < 3) {
      // Parapet: a lighter coping stone and the shade just inside it.
      float coping = 1.0 - smoothstep(0.45 - pixel * 0.5, 0.45 + pixel * 0.5, rim);
      deck = mix(deck * mix(0.55, 1.0, smoothstep(0.4, 2.2, rim)), wall * 1.25, coping * min(1.0, 0.9 / max(pixel, 0.9)));
    } else {
      deck = vec3(0.16, 0.17, 0.175) * tone * (roof ? 1.0 : 0.8);
    }
    color = deck * incoming;
    if (part == 5) {
      // Aircraft warning light on the tallest towers.
      float lamp = smoothstep(vSpan.y - 1.6, vSpan.y - 0.8, vLocal.y);
      color = vec3(0.05) * incoming + vec3(2.4, 0.13, 0.05) * lamp * (0.55 + 0.45 * sin(uClock * 1.7 + float(file)));
    }
  } else {
    bool alongZ = abs(n.x) > 0.5;
    float halfWidth = alongZ ? vBox.w : vBox.z;
    float across = (alongZ ? inPart.y : inPart.x) + halfWidth;
    float side = alongZ ? n.x : n.z;
    float pier = 0.45;
    float bays = max(1.0, floor((2.0 * halfWidth - 2.0 * pier) / style.x + 0.5));
    float bay = max(0.6, (2.0 * halfWidth - 2.0 * pier) / bays);
    vec2 grid = vec2((across - pier) / bay, vLocal.y / FLOOR_HEIGHT);
    vec2 w = max(vec2(fwidth(across) / bay, fwidth(vLocal.y) / FLOOR_HEIGHT), 1e-4);

    float inFace = step(0.0, grid.x) * step(grid.x, bays) * step(vLocal.y, vSpan.y - PARAPET * step(vState.z - 0.01, vSpan.y));
    float shop = 1.0 - step(1.0, grid.y);
    vec2 margin = 0.5 - 0.5 * mix(style.yz, vec2(0.86, 0.74), shop);
    vec2 sill = vec2(margin.x, mix(margin.y * 1.15, 0.12, shop));
    vec2 head = vec2(1.0 - margin.x, sill.y + 1.0 - 2.0 * margin.y);
    float glass = stripes(grid.x, sill.x, head.x, w.x) * stripes(grid.y, sill.y, head.y, w.y) * inFace;

    // Wall: courses or panels up close, plain colour from afar.
    float near = exp(-dist / 90.0);
    float courses = stripes(vLocal.y / 0.32, 0.06, 1.0, fwidth(vLocal.y) / 0.32);
    float joints = stripes(grid.x, 0.02, 0.98, w.x) * stripes(grid.y, 0.03, 1.0, w.y);
    float grime = 0.82 + 0.3 * fbm(vec2(across * 0.35, vLocal.y * 0.12) + float(file % 97));
    vec3 surface = wall * grime * mix(1.0, mix(joints, courses, step(style.w, 0.45)) * 0.35 + 0.65, near);
    // A pale band of stone under every floor, and a heavier one over the ground floor.
    surface *= 1.0 + 0.45 * (1.0 - style.w) * stripes(grid.y, 0.0, 0.07, w.y) * (1.0 + 1.5 * step(grid.y, 1.2) * step(0.8, grid.y));
    // Shade under each window head and at the building's foot.
    surface *= 0.55 + 0.45 * smoothstep(0.0, 9.0, vWorld.y + 3.0);
    color = surface * incoming;

    uint faceSeed = pcg(seed + (alongZ ? 17u : 53u) + (side > 0.0 ? 7u : 0u) + uint(part) * 11u);
    float footprint = max(w.x, w.y);
    float level = max(0.0, log2(footprint * 2.2));
    float l0 = floor(level);
    float lit = vState.x * vState.w;
    vec2 cell = grid;
    vec3 bulbs = mix(windowsLit(cell, l0, lit, style.w, faceSeed), windowsLit(cell, l0 + 1.0, lit, style.w, faceSeed), level - l0);

    vec3 mirror = skyRadiance(reflect(-view, n));
    float fresnel = 0.05 + 0.75 * pow(1.0 - max(dot(n, view), 0.0), 5.0);
    vec3 pane = mirror * fresnel + incoming * vec3(0.012, 0.016, 0.018);
    vec3 shine = bulbs * 0.85;
    float bayPixels = 1.0 / footprint;
    if (uInteriors > 0.5 && bayPixels > 26.0) {
      vec3 ray = vec3((alongZ ? -view.z : -view.x), -view.y, dot(view, n));
      vec2 inCell = fract(cell);
      uint h = cellHash(faceSeed, ivec2(floor(cell)));
      vec3 inside = room(inCell, ray, vec3(bay, FLOOR_HEIGHT, 4.6), h, max(bulbs, vec3(0.006, 0.008, 0.01)) * 1.5);
      float drawn = step(unit(pcg(h + 21u)), 0.35);  // some people close the blinds
      inside = mix(inside, bulbs * 0.55 * (0.8 + 0.2 * stripes(inCell.y * 22.0, 0.0, 0.7, w.y * 22.0)), drawn);
      shine = mix(shine, inside, smoothstep(26.0, 60.0, bayPixels));
    }
    // A thin frame keeps lit windows from bleeding into the wall up close.
    float mullion = stripes(grid.x * 2.0, 0.03, 0.97, w.x * 2.0) * stripes(grid.y + (1.0 - head.y) * 0.5 + 0.18, 0.025, 1.0, w.y);
    glow = shine * glass * mix(1.0, mullion, near * (1.0 - style.w * 0.5));
    // Light spills onto the wall around a window.
    vec2 off = max(max(sill - fract(cell), fract(cell) - head), 0.0) * vec2(bay, FLOOR_HEIGHT);
    float spill = mix(exp(-6.0 * length(off)), 0.35, clamp(footprint * 2.0, 0.0, 1.0));
    color = mix(color, pane, glass) + bulbs * (1.0 - glass) * 0.05 * spill * inFace;
  }

  if (vState.y > 0.0 && !roof && part < 3) {
    // The floors under a fire burn behind their windows, the top one most.
    float below = (vState.z - vLocal.y) / FLOOR_HEIGHT;
    float flicker = 0.65 + 0.7 * valueNoise(vec2(dot(vLocal.xz, vec2(0.45)) + float(file), uClock * 3.1 - vLocal.y * 0.5));
    glow = mix(glow, vec3(2.3, 0.62, 0.10) * flicker * min(luminance(glow) * 2.0 + 0.10, 1.2), vState.y * (1.0 - smoothstep(0.8, 3.2, below)));
  }
  // A burning building is black with soot towards the top.
  color *= 1.0 - 0.45 * vState.y * smoothstep(0.3, 1.0, vLocal.y / max(vState.z, 1.0));
  color += glow;

  // The selected building is floodlit from the pavement, like a monument.
  if (role == ROLE_SELECTED) color += wall * vec3(1.0, 0.88, 0.70) * uFocus * (roof ? 0.35 : 0.30 + 1.5 * exp(-vWorld.y / (6.0 + 0.4 * vState.z)));
  float recede = uFocus * (role == 0 ? 1.0 : 0.0);
  color = mix(color, color * vec3(0.24, 0.29, 0.32) + vec3(0.0010, 0.0022, 0.0028), recede);
#ifdef GLASS
  bool outlined = true;
#else
  bool outlined = file == uHover || role != 0;
#endif
  float alpha = 1.0;
  if (outlined) {
    vec3 e = vec3(vBox.zw - abs(inPart), min(vLocal.y - vSpan.x, vSpan.y - vLocal.y));
    float line = roof ? min(e.x, e.y) : min(abs(n.x) > 0.5 ? e.y : e.x, e.z);
    float px = max(dist * uPixelAngle, 0.02);
    float outline = (1.0 - smoothstep(px * 1.0, px * 2.2, line)) * (part < 3 ? 1.0 : 0.0);
#ifdef GLASS
    color = mix(color, vec3(0.07, 0.11, 0.115), vVeil * 0.8);
    alpha = mix(1.0, 0.06 + 0.34 * outline, vVeil);
#else
    float strength = file == uHover ? 1.0 : (role == ROLE_SELECTED ? 1.0 : 0.35) * uFocus;
    color += (vec3(0.55, 0.62, 0.60) * outline + wall * 0.02) * strength;
#endif
  }
  outColor = vec4(applyFog(color, cameraPosition, vWorld), alpha);
}
