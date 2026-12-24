flat in int vFile;
out vec4 outId;
void main() {
  int id = vFile + 1;
  outId = vec4(id & 255, (id >> 8) & 255, (id >> 16) & 255, 255) / 255.0;
}
