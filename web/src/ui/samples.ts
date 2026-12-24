import { svg } from './dom';

export type Sample = 'footprint' | 'height' | 'windows' | 'fire' | 'smoke' | 'road' | 'tunnel';

/** Small drawings of what the renderer shows. Always beside a name, so they are decorative. */
export function drawSample(sample: Sample, name: string): SVGSVGElement {
  const path = (d: string, ink: string): SVGPathElement => svg('path', { d, class: ink });
  const shapes: Record<Sample, SVGPathElement[]> = {
    footprint: [path('M4 20 20 12 36 20 20 28Z', 'ink-line'), path('M12 20 20 16 28 20 20 24Z', 'ink-fill')],
    height: [path('M13 28V8h9v20Z', 'ink-fill'), path('M30 28V8M27 11l3-3 3 3M27 25l3 3 3-3', 'ink-line')],
    windows: [path('M11 28V6h18v22Z', 'ink-fill'), path('M14 9h3v3h-3ZM23 9h3v3h-3ZM18.5 14.5h3v3h-3ZM14 20h3v3h-3Z', 'lamp-fill')],
    fire: [path('M20 5c1 5 7 8 7 14.5a7 7 0 0 1-14 0c0-3 1.5-5 3-6.5 0 2 1 3.5 2 4 0-5 .5-9 2-12Z', 'fire-fill')],
    smoke: [path('M13 29c-5-4 4-7 0-12s4-7 0-12M21 29c-5-4 4-7 0-12s4-7 0-12M29 29c-5-4 4-7 0-12s4-7 0-12', 'ink-line')],
    road: [path('M4 20C14 20 24 6 36 6', 'road-out-line'), path('M4 28C14 28 24 14 36 14', 'road-in-line')],
    tunnel: [path('M4 12h7c0 0 0 10 9 10s9-10 9-10h7', 'tunnel-line')],
  };
  return svg('svg', { class: name, viewBox: '0 0 40 32', 'aria-hidden': 'true' }, ...shapes[sample]);
}
