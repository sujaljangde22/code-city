uniform highp usampler2D uState;   // see data/state.ts
uniform highp sampler2D uReveal;   // per district: the clock second it starts to rise
uniform int uFilesPerRow;
uniform int uSnapshots;
uniform float uTime;               // fractional snapshot
uniform float uClock;              // seconds

struct Building {
  float height;    // metres when fully risen; 0 when there is nothing to draw
  float sunk;      // metres still below ground, while being born or deleted
  float lit;       // share of lit windows
  float heat;      // how fiercely it burns, 0 = not at all
  float presence;  // 0 = empty plot, 1 = standing
};

uvec4 stateTexel(int file, int snapshot) {
  return texelFetch(uState, ivec2((file % uFilesPerRow) * uSnapshots + snapshot, file / uFilesPerRow), 0);
}

float revealed(int file, int district) {
  float start = texelFetch(uReveal, ivec2(district, 0), 0).r;
  float t = clamp((uClock - start - 0.7 * hash1(uint(file) + 91u)) / 1.3, 0.0, 1.0);
  return 1.0 - pow(1.0 - t, 3.0);
}

Building buildingAt(int file, int district) {
  int s0 = int(uTime);
  int s1 = min(s0 + 1, uSnapshots - 1);
  float f = uTime - float(s0);
  uvec4 a = stateTexel(file, s0), b = stateTexel(file, s1);
  float ha = float(a.r | (a.g << 8u)) * 0.01, hb = float(b.r | (b.g << 8u)) * 0.01;
  float eased = f * f * (3.0 - 2.0 * f);
  Building r;
  // Born and deleted buildings slide through the ground at full size; living ones gain or lose floors on top.
  if (ha > 0.0 && hb > 0.0) { r.height = mix(ha, hb, f); r.presence = 1.0; }
  else if (hb > 0.0) { r.height = hb; r.presence = eased; }
  else { r.height = ha; r.presence = ha > 0.0 ? 1.0 - eased : 0.0; }
  r.presence *= revealed(file, district);
  r.sunk = r.height * (1.0 - r.presence);
  if (r.presence <= 0.0) r.height = 0.0;
  r.lit = mix(float(a.b), float(b.b), f) / 255.0;
  r.heat = mix(float(a.a), float(b.a), f) / 255.0 * r.presence;
  return r;
}
