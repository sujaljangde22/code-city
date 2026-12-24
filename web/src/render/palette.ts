/** What tells one language from another: a line of light on every building, and a hint of colour in its walls. */
interface Facade {
  /** The line of light, as an sRGB hex. The legend shows it too. */
  line: string;
  /** Muted on purpose, because the walls of most buildings are close to white. */
  wall: string;
}

/** By language, see `lang` in docs/FORMAT.md. */
export const FACADES: readonly Facade[] = [
  { line: '#d5dbe2', wall: '#77726a' }, // other text
  { line: '#5f9dff', wall: '#5c7a9e' }, // Python
  { line: '#ffbe2e', wall: '#b8984e' }, // JavaScript
  { line: '#25b8ff', wall: '#3f78a8' }, // TypeScript
  { line: '#ff8f52', wall: '#b87650' }, // JSX
  { line: '#2be3cf', wall: '#3c8d8f' }, // TSX
  { line: '#c3ced6', wall: '#8b9094' }, // C and C++
  { line: '#86ecff', wall: '#74aab6' }, // Go
  { line: '#ff6b36', wall: '#99553a' }, // Rust
  { line: '#ff5b4a', wall: '#9c5148' }, // Java and Kotlin
  { line: '#ff3f62', wall: '#8f3f4a' }, // Ruby
  { line: '#9c88ff', wall: '#75739f' }, // PHP
  { line: '#b9f25a', wall: '#566656' }, // shell
  { line: '#ff7a38', wall: '#b8653f' }, // HTML and templates
  { line: '#b57dff', wall: '#7f679f' }, // CSS
  { line: '#ffd9a6', wall: '#c4bba8' }, // docs
  { line: '#4ee695', wall: '#848a90' }, // config
];

/** The wall colour a shader uses: linear, and drained a little, because dusk leaves few colours. */
export function wallColor(hex: string): [number, number, number] {
  const [r, g, b] = srgbToLinear(hex);
  const grey = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const drain = (v: number): number => (v + (grey - v) * 0.38) * 0.8;
  return [drain(r), drain(g), drain(b)];
}

export function srgbToLinear(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  const channel = (v: number): number => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  return [channel(((n >> 16) & 255) / 255), channel(((n >> 8) & 255) / 255), channel((n & 255) / 255)];
}
