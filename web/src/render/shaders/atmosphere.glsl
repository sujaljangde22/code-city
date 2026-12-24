uniform vec3 uKeyDir;
uniform float uFogDensity;  // per metre, at street level
uniform float uFogFalloff;  // per metre of height
uniform vec4 uMapRect;      // world x, z of the light maps' corner and 1 / size: also where the city is
uniform float uFocus;       // 0 = whole city, 1 = one file selected, the rest recedes

const vec3 KEY_LIGHT = vec3(1.30, 0.62, 0.36);  // the afterglow
const vec3 SODIUM = vec3(1.0, 0.60, 0.26);
const vec3 HAZE = vec3(0.13, 0.17, 0.28);

/** Sky without clouds and stars. Fog fades to nearly this, so the horizon has no hard seam. */
vec3 skyRadiance(vec3 dir) {
  float up = max(dir.y, 0.0);
  float toSunset = dot(normalize(dir.xz + 1e-5), normalize(vec2(0.35, -0.93))) * 0.5 + 0.5;
  vec3 zenith = vec3(0.020, 0.052, 0.140);
  vec3 middle = mix(vec3(0.060, 0.115, 0.235), vec3(0.150, 0.175, 0.280), toSunset * toSunset);
  vec3 band = mix(vec3(0.150, 0.170, 0.270), vec3(0.95, 0.42, 0.20), pow(toSunset, 3.0));
  return mix(mix(middle, zenith, 1.0 - exp(-up * 3.4)), band, exp(-up * 13.0));
}
/** What the air itself looks like in a direction, at the height of the horizon or above it. */
vec3 hazeTowards(vec3 dir) { return mix(skyRadiance(normalize(vec3(dir.x, max(dir.y, 0.0) + 1e-4, dir.z))), HAZE, 0.45); }

/** Share of light that gets through the air between two points. Fog thins out exponentially with height. */
float fogTransmittance(vec3 from, vec3 to) {
  vec3 ray = to - from;
  float rise = ray.y * uFogFalloff;
  float slope = abs(rise) < 1e-3 ? 1.0 : (1.0 - exp(-rise)) / rise;
  return exp(-uFogDensity * length(ray) * exp(-max(from.y, 0.0) * uFogFalloff) * slope);
}
vec3 applyFog(vec3 color, vec3 from, vec3 to) { return mix(hazeTowards(normalize(to - from)), color, fogTransmittance(from, to)); }
