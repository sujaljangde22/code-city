#include <common>
uniform mat4 viewMatrix;
uniform mat4 projectionMatrix;
uniform vec2 uResolution;
in vec4 position;    // corner x and y, kind (0 plate, 1 stem)
in vec3 aAnchor;
in vec4 aCell;       // atlas rectangle in uv
in vec3 aShape;      // width / height, plate height in pixels, opacity
in float aFoot;      // where the stem meets the roofs
out vec2 vUv;
flat out float vOpacity;
flat out int vKind;
void main() {
  vec4 clip = projectionMatrix * viewMatrix * vec4(aAnchor, 1.0);
  vOpacity = aShape.z;
  vKind = int(position.z);
  if (clip.w <= 0.5 || vOpacity <= 0.004) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
  vec2 px = 2.0 / uResolution;
  if (vKind == 0) {
    vec2 corner = position.xy * 0.5 + vec2(0.0, 0.5);
    // Whole pixels keep the lettering sharp.
    vec2 center = floor(clip.xy / clip.w / px) * px;
    gl_Position = vec4(center + corner * vec2(aShape.x, 1.0) * aShape.y * px, clip.z / clip.w, 1.0);
    vUv = mix(aCell.xy, aCell.zw, position.xy * 0.5 + 0.5);
  } else {
    vec4 foot = projectionMatrix * viewMatrix * vec4(aAnchor.x, aFoot, aAnchor.z, 1.0);
    vec4 at = position.y > 0.0 ? clip : foot;
    gl_Position = vec4(at.xy / at.w + vec2(position.x * 0.75 * px.x, 0.0), at.z / at.w, 1.0);
    vUv = vec2(position.y * 0.5 + 0.5);
  }
}
