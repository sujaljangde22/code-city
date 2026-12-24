uniform sampler2D uAtlas;
in vec2 vUv;
flat in float vOpacity;
flat in int vKind;
layout(location = 0) out vec4 outColor;
void main() {
  if (vKind == 1) {
    float a = 0.55 * vUv.x * vOpacity;
    outColor = vec4(vec3(0.40, 0.50, 0.47) * a, a);
    return;
  }
  // The atlas is premultiplied sRGB; the plate glows as if lit by its own small lamps.
  vec4 t = texture(uAtlas, vUv, -0.6);
  vec3 c = t.a > 0.0 ? pow(t.rgb / t.a, vec3(2.2)) : vec3(0.0);
  outColor = vec4(c * 1.05 * t.a, t.a) * vOpacity;
}
