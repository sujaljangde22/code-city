import { svg } from './dom';

/** Drawn for this app on a 24 unit grid, with round ends and even strokes. */
const PATHS = {
  search: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13ZM15.5 15.5 21 21',
  orbit: 'M9.5 15.5v-11h5v11ZM6.8 10.2C4.5 10.9 3 12.1 3 13.700c0 2.6 4 4.8 9 4.800s9-2.2 9-4.800c0-1.6-1.5-2.8-3.8-3.500M14.5 21.5 11.5 18.500l3-3',
  walk: 'M13 2.8a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4ZM12.2 8 11 14l3.6 3 1 5M11 14l-1.4 3.6L6.5 22M12.2 8 8 10v4M12.2 8l2.6 3.4 3.7 1',
  flyover: 'M2.5 19c3.5 0 3.5-5 7-5s3.2 3.5 6 3.5M21.5 3 12.8 7l3.2 1.6L17.6 12Z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3.6-3.6a4 4 0 0 0-5.7-5.7l-1.4 1.4M14 10a4 4 0 0 0-5.7 0l-3.6 3.6a4 4 0 0 0 5.7 5.7l1.4-1.4',
  legend: 'M4 5h4v4H4ZM4 15h4v4H4ZM12 7h8M12 17h8',
  help: 'M8.2 8.8c0-2.2 1.7-3.8 3.9-3.8s3.8 1.5 3.8 3.5c0 2.8-3.7 3-3.7 6M12.2 17.6v2.4',
  close: 'M5.5 5.5l13 13M18.5 5.5l-13 13',
  overview: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5M9 9h6v6H9Z',
  back: 'M20 12H5M11.5 5.5 5 12l6.5 6.5',
  ahead: 'M12 20V5M5.5 11.5 12 5l6.5 6.5',
  external: 'M9 5H5v14h14v-4M13 5h6v6M19 5l-8.5 8.5',
  more: 'M4 7h16M4 12h16M4 17h16',
  expand: 'M5 15l7-7 7 7',
  check: 'M4.5 12.5 10 18 19.5 6.5',
  warning: 'M12 4 2.8 20h18.4ZM12 10v5M12 16.8v1.4',
} as const;

const SOLID = {
  skyline: 'M2 21V11h5.500v10ZM9.200 21V3h5.500v18ZM16.500 21V8H22v13Z',
  play: 'M7 4.5v15L19.5 12Z',
  pause: 'M6 5h4.2v14H6ZM13.8 5H18v14h-4.2Z',
} as const;

export type IconName = keyof typeof PATHS | keyof typeof SOLID;

/** Always decorative: the control around it carries the name. */
export function icon(name: IconName): SVGSVGElement {
  const solid = name in SOLID;
  return svg(
    'svg',
    { class: solid ? 'icon icon--solid' : 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' },
    svg('path', { d: solid ? SOLID[name as keyof typeof SOLID] : PATHS[name as keyof typeof PATHS] }),
  );
}
