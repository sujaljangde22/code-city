uniform vec3 uMoonDir;
uniform float uFogDensity;  // per metre, at street level
uniform float uFogFalloff;  // per metre of height
uniform vec4 uMapRect;      // world x, z of the light maps' corner and 1 / size: also where the city is
uniform float uFocus;       // 0 = whole city, 1 = one file selected, the rest recedes

const vec3 MOONLIGHT = vec3(0.62, 0.88, 1.05);
const vec3 SODIUM = vec3(1.0, 0.56, 0.20);

/** Sky without moon disc and stars. Fog fades to this, so the horizon has no seam. */
vec3 skyRadiance(vec3 dir) {
  float up = max(dir.y, 0.0);
  vec3 zenith = vec3(0.0060, 0.0160, 0.0275);
  vec3 horizon = vec3(0.0190, 0.0510, 0.0670);
  vec3 c = mix(horizon, zenith, 1.0 - exp(-up * 4.2));
  c += vec3(0.030, 0.019, 0.009) * exp(-up * 15.0);
  float toMoon = max(dot(dir, uMoonDir), 0.0);
  c += vec3(0.026, 0.044, 0.050) * pow(toMoon, 6.0) + vec3(0.06, 0.08, 0.085) * pow(toMoon, 90.0);
  return c;
}

float fogTransmittance(vec3 from, vec3 to) {
  vec3 ray = to - from;
  float rise = ray.y * uFogFalloff;
  float slope = abs(rise) < 1e-3 ? 1.0 : (1.0 - exp(-rise)) / rise;
  return exp(-uFogDensity * length(ray) * exp(-max(from.y, 0.0) * uFogFalloff) * slope);
}
vec3 applyFog(vec3 color, vec3 from, vec3 to) {
  vec3 dir = normalize(to - from);
  dir.y = max(dir.y, 0.0);
  vec3 haze = skyRadiance(normalize(dir + vec3(0.0, 1e-4, 0.0)));
  // Between the buildings the haze is lit by the street lamps.
  vec2 inCity = smoothstep(48.0, 115.0, -uMapRect.xy - abs(to.xz)); // the map is centred and 60 m wider than the city
  haze += vec3(0.115, 0.058, 0.020) * inCity.x * inCity.y * exp(-max(to.y, 0.0) / 24.0) * (1.0 - 0.8 * uFocus);
  return mix(haze, color, fogTransmittance(from, to));
}
