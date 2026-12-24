/** Light and dark between the tufts of leaves of a crown. Where a tuft is smaller than a pixel they blend into one tone. */
float tufts(vec3 p, vec3 n) {
  float pixel = max(length(fwidth(p)), 1e-3);
  // Noise in the three planes of space, by how much the surface faces each: one plane alone would show as streaks.
  vec3 side = abs(n) / (abs(n.x) + abs(n.y) + abs(n.z));
  float tuft = dot(side, vec3(valueNoise(p.zy * 2.4), valueNoise(p.xz * 2.4), valueNoise(p.xy * 2.4)));
  float fine = dot(side, vec3(valueNoise(p.zy * 8.0), valueNoise(p.xz * 8.0), valueNoise(p.xy * 8.0)));
  return 0.35 + 0.9 * mix(0.5, tuft, clamp(0.5 / pixel, 0.0, 1.0)) + 0.8 * mix(0.25, fine * fine, clamp(0.12 / pixel, 0.0, 1.0));
}
