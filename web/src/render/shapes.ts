/** Small shapes that are drawn many times. */
import { BufferAttribute, BufferGeometry, Float32BufferAttribute, IcosahedronGeometry } from 'three';

export type Point = readonly [x: number, y: number, z: number];

/** A unit box without a bottom, x and z in -1..1 and y in 0..1. The top is the first of its five faces. */
export function unitBox(): { position: Float32Array; normal: Float32Array; index: Uint16Array } {
  const faces: { normal: Point; corners: Point[] }[] = [
    { normal: [0, 1, 0], corners: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
    { normal: [1, 0, 0], corners: [[1, 0, 1], [1, 0, -1], [1, 1, -1], [1, 1, 1]] },
    { normal: [-1, 0, 0], corners: [[-1, 0, -1], [-1, 0, 1], [-1, 1, 1], [-1, 1, -1]] },
    { normal: [0, 0, 1], corners: [[-1, 0, 1], [1, 0, 1], [1, 1, 1], [-1, 1, 1]] },
    { normal: [0, 0, -1], corners: [[1, 0, -1], [-1, 0, -1], [-1, 1, -1], [1, 1, -1]] },
  ];
  return {
    position: Float32Array.from(faces.flatMap(({ corners }) => corners.flat())),
    normal: Float32Array.from(faces.flatMap(({ normal }) => [normal, normal, normal, normal].flat())),
    index: Uint16Array.from(faces.flatMap((_, face) => [0, 1, 2, 0, 2, 3].map((corner) => face * 4 + corner))),
  };
}

/** A ball of radius 1 that shares its corners: 12 of them at `detail` 0, 42 at 1. */
export function ball(detail: number): { points: Point[]; triangles: number[] } {
  const position = new IcosahedronGeometry(1, detail).getAttribute('position');
  const points: Point[] = [];
  const known = new Map<string, number>();
  const triangles = Array.from({ length: position.count }, (_, i) => {
    const point: Point = [position.getX(i), position.getY(i), position.getZ(i)];
    const key = point.map((v) => Math.round(v * 1e4)).join();
    let at = known.get(key);
    if (at === undefined) {
      known.set(key, (at = points.length));
      points.push(point);
    }
    return at;
  });
  return { points, triangles };
}

/** A trunk with `sides` sides, which tree.vert.glsl puts under a crown: y is -3 at its foot and -2 at its top. */
export function trunkShape(sides: number): { points: Point[]; triangles: number[] } {
  const points: Point[] = [];
  const triangles: number[] = [];
  for (let side = 0; side < sides; side++) {
    const angle = (side / sides) * 2 * Math.PI;
    points.push([Math.cos(angle), -3, Math.sin(angle)], [Math.cos(angle), -2, Math.sin(angle)]);
    const [foot, next] = [side * 2, ((side + 1) % sides) * 2];
    triangles.push(foot, foot + 1, next + 1, foot, next + 1, next);
  }
  return { points, triangles };
}

/** A car's outline from the side, from the foot of its back over the roof to the nose: x along it and y up. */
const CAR_OUTLINE = [
  [-0.5, 0.16], [-0.5, 0.6], [-0.43, 0.68], [-0.33, 0.71], [-0.18, 1], [0.08, 1], [0.25, 0.7], [0.44, 0.6], [0.5, 0.5], [0.5, 0.16],
] as const;

/**
 * A car one unit long, high and wide that drives towards +x: its outline, pulled out to both sides, a dark box below it,
 * and four squares just outside of it, from which car.frag.glsl cuts the wheels.
 */
export function carShape(): BufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  const triangle = (a: Point, b: Point, c: Point): void => {
    const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const length = Math.hypot(...n) || 1;
    for (const corner of [a, b, c]) {
      position.push(...corner);
      normal.push(n[0] / length, n[1] / length, n[2] / length);
    }
  };
  // The cabin is narrower than the body.
  const half = (y: number): number => (y > 0.75 ? 0.37 : 0.5);
  CAR_OUTLINE.forEach(([x0, y0], i) => {
    const [x1, y1] = CAR_OUTLINE[(i + 1) % CAR_OUTLINE.length];
    const near = (x: number, y: number): Point => [x, y, half(y)];
    const far = (x: number, y: number): Point => [x, y, -half(y)];
    triangle(far(x0, y0), near(x0, y0), near(x1, y1));
    triangle(far(x0, y0), near(x1, y1), far(x1, y1));
    triangle([-0.05, 0.7, 0.5], near(x1, y1), near(x0, y0));
    triangle([-0.05, 0.7, -0.5], far(x0, y0), far(x1, y1));
  });
  const square = (a: Point, b: Point, c: Point, d: Point): void => {
    triangle(a, b, c);
    triangle(a, c, d);
  };
  const [low, high, back, nose, side] = [0.03, 0.17, -0.44, 0.45, 0.43];
  square([back, low, side], [nose, low, side], [nose, high, side], [back, high, side]);
  square([nose, low, -side], [back, low, -side], [back, high, -side], [nose, high, -side]);
  square([nose, low, side], [nose, low, -side], [nose, high, -side], [nose, high, side]);
  square([back, low, -side], [back, low, side], [back, high, side], [back, high, -side]);
  for (const x of [-0.31, 0.31]) {
    const [x0, x1, top, out] = [x - 0.08, x + 0.08, 0.46, 0.51];
    square([x0, 0, out], [x1, 0, out], [x1, top, out], [x0, top, out]);
    square([x1, 0, -out], [x0, 0, -out], [x0, top, -out], [x1, top, -out]);
  }
  const shape = new BufferGeometry();
  shape.setAttribute('position', new Float32BufferAttribute(position, 3));
  shape.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  return shape;
}

export const indexOf = (triangles: ArrayLike<number>): BufferAttribute => new BufferAttribute(Uint16Array.from(triangles), 1);
