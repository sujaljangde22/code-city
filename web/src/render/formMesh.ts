/**
 * The one mesh that the vertex shader bends into every form of layout/forms.ts: rings from the ground to the roof, and
 * what stands on top of them. It comes in several levels of detail that share their buffers, each a range of the index.
 */
import { BufferGeometry, Float32BufferAttribute } from 'three';
import { ball, indexOf } from './shapes';

/** The part of a building a vertex belongs to. Numbers as in massing.glsl. */
export const enum Surface { Wall, Ledge, Rim, Inside, Deck, Core, Mast, Bush }

export const enum Detail {
  Near, Middle, Far, Least,
  /** For the light. It has a parapet, because a plain lid as high as that would leave the whole roof in the shade. */
  Shadow,
}
const ALL = [Detail.Near, Detail.Middle, Detail.Far, Detail.Least, Detail.Shadow] as const;

interface Level {
  /** Corners per quarter turn. */
  arc: number;
  /** From the ground to the roof. A multiple or a divisor of the number of tiers in massing.glsl. */
  rows: number;
  /** Whether the parapet stands up from the roof. */
  parapet: boolean;
  /** Whether the housing of the lifts stands on it. */
  core: boolean;
  bushes: number;
  /** Detail of each bush, see `ball`. */
  round: number;
}
/** By `Detail`. */
const LEVELS: readonly Level[] = [
  { arc: 8, rows: 12, parapet: true, core: true, bushes: 9, round: 1 },
  { arc: 4, rows: 6, parapet: true, core: true, bushes: 5, round: 0 },
  { arc: 3, rows: 6, parapet: false, core: true, bushes: 0, round: 0 },
  { arc: 2, rows: 3, parapet: false, core: false, bushes: 0, round: 0 },
  { arc: 3, rows: 6, parapet: true, core: true, bushes: 0, round: 0 },
];

export interface FormMesh {
  /** Attributes `aRing` and `aSpot`; building.vert.glsl says what is in them. */
  shape: BufferGeometry;
  /** Part of the index for each of the levels asked for. */
  ranges: { start: number; count: number }[];
}

type Four = readonly [number, number, number, number];

/** Collects corners and triangles. */
class Sketch {
  readonly ring: number[] = [];
  readonly spot: number[] = [];
  readonly triangles: number[] = [];

  /** Returns the number of the new corner. */
  corner(ring: Four, up: number, row: number, surface: Surface, place: number): number {
    this.ring.push(...ring);
    this.spot.push(up, row, surface, place);
    return this.ring.length / 4 - 1;
  }

  quad(a: number, b: number, c: number, d: number): void {
    this.triangles.push(a, b, c, a, c, d);
  }
}

/** Corners of a plan counterclockwise as seen from below: which corner of the rectangle, the direction on its arc, and the place around in quarters. */
function planOf(arc: number): { ring: Four; place: number }[] {
  const plan = ([[1, 1], [-1, 1], [-1, -1], [1, -1]] as const).flatMap(([x, z], quarter) =>
    Array.from({ length: arc + 1 }, (_, i) => {
      const angle = ((quarter + i / arc) * Math.PI) / 2;
      return { ring: [x, z, Math.cos(angle), Math.sin(angle)] as const, place: quarter + (i / arc) * 0.999 };
    }));
  return [...plan, { ring: [1, 1, 1, 0], place: 4 }]; // the first corner again, at the end of the way around
}

function drawLevel(sketch: Sketch, { arc, rows, parapet, core, bushes, round }: Level): void {
  const plan = planOf(arc);
  const roof = (rows - 0.5) / rows;
  const loop = (up: number, row: number, surface: Surface): number => {
    const corners = plan.map(({ ring, place }) => sketch.corner(ring, up, row, surface, place));
    return corners[0];
  };
  const join = (low: number, high: number, bothSides: boolean): void => {
    for (let i = 0; i < plan.length - 1; i++) {
      sketch.quad(low + i, high + i, high + i + 1, low + i + 1);
      if (bothSides) sketch.quad(low + i, low + i + 1, high + i + 1, high + i);
    }
  };

  for (let r = 0; r < rows; r++) {
    const row = (r + 0.5) / rows;
    join(loop(r / rows, row, Surface.Wall), loop((r + 1) / rows, row, Surface.Wall), false);
    // Between two rows of different tiers: a terrace, or the underside of a floor that juts out.
    if (r > 0) join(loop(r / rows, row - 1 / rows, Surface.Ledge), loop(r / rows, row, Surface.Ledge), true);
  }

  // Beyond 1 the share of the height counts the rings of the parapet: 0 its outer edge, 1 its inner edge, 2 its foot.
  if (parapet) {
    join(loop(1, roof, Surface.Rim), loop(2, roof, Surface.Rim), true);
    join(loop(3, roof, Surface.Inside), loop(2, roof, Surface.Inside), true);
  }
  const deck = parapet ? 3 : 1;
  const edge = loop(deck, roof, Surface.Deck);
  const middle = sketch.corner([0, 0, 0, 0], deck, roof, Surface.Deck, 0);
  for (let i = 0; i < plan.length - 1; i++) sketch.triangles.push(middle, edge + i + 1, edge + i);

  /** The walls of a unit box; `place` numbers its faces. */
  const box = (surface: Surface): void => {
    ([[1, 0, 0, 1], [-1, 0, 0, -1], [0, 1, -1, 0], [0, -1, 1, 0]] as const).forEach(([ox, oz, ux, uz], face) => {
      const [a, b, c, d] = ([[-1, 0], [1, 0], [1, 1], [-1, 1]] as const).map(([side, up]) => sketch.corner([ox + ux * side, up, oz + uz * side, face], 1, roof, surface, face));
      sketch.quad(a, d, c, b);
    });
  };
  if (core) {
    box(Surface.Core);
    const [a, b, c, d] = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([x, z]) => sketch.corner([x, 1, z, 4], 1, roof, Surface.Core, 4));
    sketch.quad(a, d, c, b);
  }
  box(Surface.Mast);

  const { points, triangles } = ball(round);
  for (let bush = 0; bush < bushes; bush++) {
    const [first] = points.map((point) => sketch.corner([...point, bush], 1, roof, Surface.Bush, bush));
    for (const corner of triangles) sketch.triangles.push(first + corner);
  }
}

export function formMesh(details: readonly Detail[] = ALL): FormMesh {
  const sketch = new Sketch();
  const ranges = details.map((detail) => {
    const start = sketch.triangles.length;
    drawLevel(sketch, LEVELS[detail]);
    return { start, count: sketch.triangles.length - start };
  });
  const shape = new BufferGeometry();
  shape.setAttribute('aRing', new Float32BufferAttribute(sketch.ring, 4));
  shape.setAttribute('aSpot', new Float32BufferAttribute(sketch.spot, 4));
  shape.setIndex(indexOf(sketch.triangles));
  return { shape, ranges };
}
