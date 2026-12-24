uniform highp sampler2DShadow uShadowMap;
uniform mat4 uShadowMatrix;
uniform float uShadows;      // 0 or 1
uniform sampler2D uLampMap;  // street lamps seen from above, baked once per city
uniform sampler2D uFireMap;  // fires seen from above, redrawn while anything burns

/** Share of the main light that reaches a point. */
float keyShadow(vec3 world, vec3 normal) {
  if (uShadows < 0.5) return 1.0;
  vec4 p = uShadowMatrix * vec4(world + normal * 0.7, 1.0);
  if (any(greaterThan(abs(p.xyz - 0.5), vec3(0.5)))) return 1.0;
  float texel = 1.0 / float(textureSize(uShadowMap, 0).x);
  float sum = 0.0;
  sum += texture(uShadowMap, p.xyz + vec3(-0.6, -0.9, 0.0) * texel);
  sum += texture(uShadowMap, p.xyz + vec3(0.9, -0.6, 0.0) * texel);
  sum += texture(uShadowMap, p.xyz + vec3(0.6, 0.9, 0.0) * texel);
  sum += texture(uShadowMap, p.xyz + vec3(-0.9, 0.6, 0.0) * texel);
  return sum * 0.25;
}
vec2 mapUv(vec2 xz) { return (xz - uMapRect.xy) * uMapRect.zw; }
/** Sodium light of the street lamps, fading with height above the street. */
vec3 lampLight(vec2 xz, float y) { return SODIUM * texture(uLampMap, mapUv(xz)).r * (0.72 * exp(-max(y, 0.0) / 6.0) + 0.28 * exp(-max(y, 0.0) / 26.0)); }
vec3 fireLight(vec2 xz, float y) {
  vec4 f = texture(uFireMap, mapUv(xz));
  float away = (y - f.a) / 26.0;
  return f.rgb / (1.0 + away * away);
}
