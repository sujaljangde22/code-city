#include <common>
#include <atmosphere>

uniform vec3 cameraPosition;
uniform float uClock;
uniform sampler2D uMirror;     // the city upside down, or black when the quality tier has no mirror pass
uniform vec2 uResolution;
uniform float uMirrored;
uniform float uPixelAngle;

in vec3 vWorld;
layout(location = 0) out vec4 outColor;

/** Slope of one octave of waves, gone before its wavelength gets as small as a pixel. The loss is added to `rough`. */
vec2 waves(vec2 p, float wavelength, float amplitude, vec2 drift, float pixel, inout float rough) {
  float seen = smoothstep(0.9, 0.25, pixel / wavelength);
  rough += (1.0 - seen) * amplitude * amplitude;
  if (seen <= 0.0) return vec2(0.0);
  vec2 q = (p + drift * uClock) / wavelength;
  vec2 a = vec2(valueNoise(q), valueNoise(q.yx * 1.13 + 41.0)) - 0.5;
  return a * 2.0 * amplitude * seen;
}

void main() {
  vec3 toCamera = cameraPosition - vWorld;
  float dist = length(toCamera);
  vec3 view = toCamera / dist;
  float pixel = dist * uPixelAngle / max(view.y, 0.05);
  float rough = 0.0010;
  vec2 slope = waves(vWorld.xz, 23.0, 0.020, vec2(1.6, 0.7), pixel, rough);
  slope += waves(vWorld.xz, 8.0, 0.032, vec2(-1.1, 1.3), pixel, rough);
  slope += waves(vWorld.xz, 2.7, 0.045, vec2(0.8, -1.0), pixel, rough);
  slope += waves(vWorld.xz, 0.9, 0.050, vec2(-0.6, -0.5), pixel, rough);
  vec3 n = normalize(vec3(slope.x, 1.0, slope.y));
  float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(n, view), 0.0), 5.0);

  vec3 r = reflect(-view, n);
  r.y = abs(r.y);
  vec3 sky = skyRadiance(r);
  vec3 mirror = sky;
  if (uMirrored > 0.5) {
    vec2 uv = gl_FragCoord.xy / uResolution;
    // Small waves smear a light towards the viewer far more than sideways.
    vec4 sum = vec4(0.0);
    float weights = 0.0;
    float jitter = unit(cellHash(3u, ivec2(gl_FragCoord.xy)));
    for (int i = 0; i < 8; i++) {
      float s = (float(i) + jitter) / 8.0 - 0.5;
      vec2 at = uv + vec2(slope.x * 0.22, slope.y * 0.35 + s * 0.085);
      float w = 1.0 - abs(s) * 1.6;
      sum += textureLod(uMirror, clamp(at, 0.002, 0.998), 1.6) * w;
      weights += w;
    }
    sum /= weights;
    mirror = sum.rgb * 1.5 + sky * (1.0 - sum.a);
  }
  // The path of the light: a lobe as wide as the waves too small to draw.
  vec3 h = normalize(view + uKeyDir);
  float tilt = dot(h.xz - n.xz, h.xz - n.xz) / (h.y * h.y);
  float glint = exp(-tilt / (2.2 * rough)) * 0.0010 / rough;
  vec3 deep = vec3(0.006, 0.016, 0.030);
  vec3 color = mix(deep, mirror, fresnel) + KEY_LIGHT * glint * (0.25 + fresnel);
  // The far sea melts into the haze before its plane ends.
  outColor = vec4(mix(applyFog(color, cameraPosition, vWorld), hazeTowards(vec3(-view.x, 0.0, -view.z)), smoothstep(3500.0, 19000.0, dist)), 1.0);
}
