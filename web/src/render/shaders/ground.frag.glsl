#include <common>
#include <atmosphere>
#include <light>

uniform vec3 cameraPosition;
uniform float uPixelAngle;
uniform float uGrain;   // 0 or 1
uniform float uGlass;   // 0 = solid ground, 1 = seen through to the tunnels

in vec3 vWorld;
in vec2 vInRect;
flat in vec3 vNormal;
flat in vec2 vHalf;
flat in int vLayer;
flat in float vPresence;

layout(location = 0) out vec4 outColor;

// Layers, see ground.ts: 0 is the asphalt under everything, 4 a building plot.
const int ROAD = 1;
const int DISTRICT = 2;
const int FOLDER = 3;

void main() {
  vec3 toCamera = cameraPosition - vWorld;
  float dist = length(toCamera);
  vec3 view = toCamera / dist;
  float px = max(dist * uPixelAngle / max(abs(view.y), 0.08), 0.004);
  vec2 edge = vHalf - abs(vInRect);
  float rim = min(edge.x, edge.y);
  float along = edge.x < edge.y ? vWorld.z : vWorld.x;  // in world metres, so the slabs on both sides of a street dash in step
  float detail = exp(-dist / 160.0);
  float grit = 0.0, grain = 1.0;
  if (uGrain > 0.5) {
    // Three sizes of grit, each gone before it gets smaller than a pixel.
    vec3 seen = smoothstep(0.8, 0.25, px * vec3(2.3, 19.0, 71.0));
    if (seen.x > 0.0) grit += 0.10 * seen.x * (valueNoise(vWorld.xz * 2.3) - 0.5);
    if (seen.y > 0.0) grit += 0.26 * seen.y * (valueNoise(vWorld.xz * 19.0) - 0.5);
    if (seen.z > 0.0) grit += 0.55 * seen.z * (valueNoise(vWorld.xz * 71.0) - 0.5);
    grain = (1.0 + grit) * (0.86 + 0.28 * fbm(vWorld.xz * 0.045));
  }

  vec3 albedo;
  float gloss = 0.0;
  if (vLayer <= ROAD) {
    albedo = vec3(0.040, 0.043, 0.047);
    gloss = 0.5;
    float line = 1.0 - smoothstep(0.09, 0.09 + px, rim);
    float dash = stripes(along / 6.0, 0.0, 0.5, fwidth(along) / 6.0);
    if (vLayer == ROAD) albedo += vec3(0.30, 0.29, 0.25) * line * dash * min(1.0, 0.2 / px);
  } else if (vLayer == DISTRICT) {
    albedo = vec3(0.105, 0.108, 0.108);
    vec2 g = vWorld.xz / 1.5;
    vec2 w = fwidth(g);
    albedo *= mix(1.0, 0.5 + 0.5 * stripes(g.x, 0.02, 1.0, w.x) * stripes(g.y, 0.02, 1.0, w.y), detail);
    albedo += vec3(0.10) * (1.0 - smoothstep(0.35, 0.35 + px, rim)) * min(1.0, 0.7 / px);
  } else if (vLayer == FOLDER) {
    albedo = vec3(0.082, 0.086, 0.088);
  } else {
    // An empty plot is bare earth with a surveyor's line around it; a used one is paved up to the walls.
    vec3 earth = vec3(0.040, 0.043, 0.036) * (uGrain > 0.5 ? 0.7 + 0.6 * fbm(vWorld.xz * 0.4) : 1.0);
    float line = smoothstep(0.35 - px, 0.35, rim) * (1.0 - smoothstep(0.5, 0.5 + px, rim)) * min(1.0, 0.3 / px);
    earth += vec3(0.085, 0.090, 0.080) * line;
    albedo = mix(earth, vec3(0.088, 0.091, 0.092), vPresence);
  }
  // Kerbstones: a district's stand up from the street, the others show only as an edge.
  if (vLayer > ROAD) albedo = mix(albedo, vec3(0.16), vNormal.y < 0.5 ? 1.0 : (1.0 - smoothstep(0.06, 0.06 + px, rim)) * min(1.0, 0.06 / px));
  albedo *= grain;

  float shadow = moonShadow(vWorld, vNormal);
  vec3 lamps = lampLight(vWorld.xz, 0.0);
  vec3 fire = fireLight(vWorld.xz, 0.0);
  vec3 incoming = MOONLIGHT * uMoonDir.y * shadow * 0.8 + skyRadiance(vec3(0.0, 1.0, 0.0)) * 1.6 + lamps * 1.9 + fire * 1.6;
  vec3 color = albedo * incoming;

  // Damp asphalt: a faint sheen of sky and lamps at grazing angles.
  float fresnel = pow(1.0 - max(view.y, 0.0), 5.0);
  if (gloss * uGrain > 0.0) {
    // The lamp map tells whether a lamp hangs where the reflected ray reaches 7.3 m. Uneven asphalt only blurs it sideways.
    vec2 ahead = -view.xz / max(view.y, 0.05) * 7.3;
    vec2 uneven = vec2(valueNoise(vWorld.xz * 1.7), valueNoise(vWorld.zx * 1.9 + 31.0)) - 0.5;
    vec2 at = vWorld.xz + uneven * min(0.05 * length(ahead), 1.6);
    float streak = 0.0;
    for (int i = 0; i < 3; i++) {
      float pool = texture(uLampMap, mapUv(at + ahead * (0.72 + 0.28 * float(i)))).r;
      streak += pool * pool;
    }
    vec3 r = reflect(-view, vec3(0.0, 1.0, 0.0));
    float wet = 0.45 + 0.9 * smoothstep(0.35, 0.7, fbm(vWorld.xz * 0.16 + 5.0));
    color += gloss * (0.05 + fresnel) * wet * (1.0 + grit) * (skyRadiance(r) * 0.8 + SODIUM * min(streak, 5.0) * 0.5);
  }

  float alpha = 1.0;
  if (uGlass > 0.0) {
    color = mix(color, color * 0.30 + vec3(0.0015, 0.0042, 0.0052), uGlass);
    alpha = mix(1.0, mix(0.42, 0.96, fresnel), uGlass);
  }
  outColor = vec4(applyFog(color, cameraPosition, vWorld), alpha);
}
