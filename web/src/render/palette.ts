/** Facade materials by language. Muted on purpose: at night a material only hints at what a building is. */

interface Facade {
  /** sRGB hex, also right for a legend. */
  color: string;
  /** Metres between window axes. */
  bay: number;
  /** Window size as a share of the bay and of the floor. */
  window: readonly [number, number];
  /** 0 = masonry with rooms, 1 = glass offices where whole floors are lit together. */
  glass: number;
}

export const FACADES: readonly Facade[] = [
  { color: '#77726a', bay: 3.4, window: [0.46, 0.46], glass: 0.1 }, // other text: plain concrete
  { color: '#5c7a9e', bay: 2.9, window: [0.52, 0.56], glass: 0.3 }, // Python: blue slate
  { color: '#b8984e', bay: 2.7, window: [0.5, 0.58], glass: 0.2 }, // JavaScript: ochre sandstone
  { color: '#3f78a8', bay: 1.9, window: [0.84, 0.76], glass: 0.9 }, // TypeScript: steel-blue curtain wall
  { color: '#b87650', bay: 2.8, window: [0.54, 0.56], glass: 0.2 }, // JSX: terracotta
  { color: '#3c8d8f', bay: 2.1, window: [0.82, 0.72], glass: 0.8 }, // TSX: green glass
  { color: '#8b9094', bay: 3.6, window: [0.62, 0.38], glass: 0.4 }, // C and C++: board-marked concrete
  { color: '#74aab6', bay: 2.4, window: [0.66, 0.6], glass: 0.6 }, // Go: pale tile
  { color: '#99553a', bay: 3.0, window: [0.5, 0.5], glass: 0.2 }, // Rust: weathering steel
  { color: '#9c5148', bay: 2.6, window: [0.46, 0.58], glass: 0.1 }, // Java and Kotlin: red brick
  { color: '#8f3f4a', bay: 2.7, window: [0.48, 0.6], glass: 0.1 }, // Ruby: dark red stone
  { color: '#75739f', bay: 2.9, window: [0.52, 0.52], glass: 0.3 }, // PHP: violet slate
  { color: '#566656', bay: 3.8, window: [0.4, 0.34], glass: 0.1 }, // shell: green-painted metal
  { color: '#b8653f', bay: 2.8, window: [0.5, 0.54], glass: 0.2 }, // HTML and templates: orange brick
  { color: '#7f679f', bay: 2.5, window: [0.6, 0.58], glass: 0.5 }, // CSS: mauve render
  { color: '#c4bba8', bay: 3.2, window: [0.42, 0.62], glass: 0.1 }, // docs: limestone
  { color: '#848a90', bay: 4.2, window: [0.56, 0.26], glass: 0.1 }, // config: corrugated sheds
];

/** The wall colour a shader uses: linear, and drained a little, because moonlight leaves few colours. */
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
