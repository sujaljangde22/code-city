in vec2 vOffset;
flat in float vHeat;
flat in float vTop;
layout(location = 0) out vec4 outColor;
void main() {
  float d2 = dot(vOffset, vOffset);
  float pool = max(0.0, 1.0 - d2);
  outColor = vec4(vec3(1.0, 0.43, 0.13) * vHeat * 3.4 * pool * pool / (1.0 + 7.0 * d2), pool > 0.0 ? vTop : 0.0);
}
