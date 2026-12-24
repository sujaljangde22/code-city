in vec2 vOffset;
flat in float vBright;
layout(location = 0) out vec4 outColor;
void main() {
  float d2 = dot(vOffset, vOffset);
  float pool = max(0.0, 1.0 - d2);
  outColor = vec4(vBright * pool * pool / (1.0 + 9.0 * d2), 0.0, 0.0, 1.0);
}
