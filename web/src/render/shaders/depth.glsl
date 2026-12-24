uniform highp sampler2D uDepth;
uniform vec2 uNearFar;

/** How far what is drawn at a point of the picture lies in front of the camera, in metres. */
float metresAway(vec2 uv) {
  float d = textureLod(uDepth, uv, 0.0).r;
  return uNearFar.x * uNearFar.y / (uNearFar.y - d * (uNearFar.y - uNearFar.x));
}
