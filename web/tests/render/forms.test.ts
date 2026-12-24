import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Form, FORMS, formOf, formsOf } from '../../src/layout/forms';
import carFragment from '../../src/render/shaders/car.frag.glsl?raw';
import { ball, carShape } from '../../src/render/shapes';
import { Detail, formMesh, Surface } from '../../src/render/formMesh';

const TEST = 2;
const LANGUAGES = 17;
const FLOORS = [1, 2, 3, 5, 9, 16, 30, 70];
const PLOTS: [halfX: number, halfZ: number][] = [[1, 1], [2, 9], [3, 3], [5, 4], [9, 9], [14, 9], [22, 20], [8, 30]];

/** The forms that many files of one kind and size get. */
const drawn = (floors: number, [halfX, halfZ]: [number, number], lang: number, flags = 0): Set<Form> =>
  new Set(Array.from({ length: 300 }, (_, file) => formOf(file, floors, halfX, halfZ, lang, flags)));

describe('formOf', () => {
  it('has a form for every kind and size of file, and uses all of them', () => {
    const used = new Set<Form>();
    for (const floors of FLOORS) {
      for (const plot of PLOTS) {
        for (let lang = 0; lang < LANGUAGES; lang++) {
          for (const flags of [0, TEST]) for (const form of drawn(floors, plot, lang, flags)) used.add(form);
        }
      }
    }
    expect([...used].sort((a, b) => a - b)).toEqual(Array.from({ length: FORMS }, (_, form) => form));
  });

  it('builds round towers only on plots that are nearly square', () => {
    for (const lang of [1, 2, 3]) {
      for (const floors of FLOORS) {
        const long = drawn(floors, [8, 13], lang);
        expect(long.has(Form.Twist) || long.has(Form.Egg)).toBe(false);
      }
    }
    expect(drawn(40, [12, 12], 1)).toContain(Form.Twist);
  });

  it('leaves out what has no weight', () => {
    // A text file of two floors may get a saucer, but no stack: that takes three tiers.
    expect([...drawn(2, [3, 3], 0)]).not.toContain(Form.Stack);
  });

  it('makes the forms of a street differ', () => {
    expect(drawn(12, [8, 8], 1).size).toBeGreaterThan(5);
  });
});

describe('formsOf', () => {
  it('gives a district the forms it has in the whole city', () => {
    const files = 60;
    const peaks = Float32Array.from({ length: files }, (_, i) => 4 + ((i * 13) % 90));
    const plots = Float32Array.from({ length: files * 4 }, (_, i) => (i % 4 < 2 ? 0 : 3 + ((i * 7) % 11)));
    const kinds = { lang: Uint8Array.from({ length: files }, (_, i) => i % LANGUAGES), flags: Uint8Array.from({ length: files }, (_, i) => (i % 3 === 0 ? TEST : 0)) };
    const whole = formsOf(peaks, plots, kinds);
    expect(formsOf(peaks.subarray(20, 45), plots, kinds, 20)).toEqual(whole.subarray(20, 45));
  });
});

describe('the constants that TypeScript and GLSL share', () => {
  const massing = readFileSync(fileURLToPath(new URL('../../src/render/shaders/massing.glsl', import.meta.url)), 'utf8');
  const constant = (name: string): number => Number(new RegExp(`\\b${name} = (\\d+)`).exec(massing)?.[1] ?? NaN);

  it('number forms and surfaces the same way', () => {
    const forms = {
      TWIST: Form.Twist, FINS: Form.Fins, EGG: Form.Egg, GARDEN: Form.Garden, WAVE: Form.Wave, CASCADE: Form.Cascade, STACK: Form.Stack,
      PODS: Form.Pods, DOME: Form.Dome, SAUCER: Form.Saucer, PORTAL: Form.Portal, GALLERY: Form.Gallery, SHELL: Form.Shell, SAIL: Form.Sail,
    };
    const surfaces = {
      WALL: Surface.Wall, LEDGE: Surface.Ledge, RIM: Surface.Rim, INSIDE: Surface.Inside,
      DECK: Surface.Deck, CORE: Surface.Core, MAST: Surface.Mast, BUSH: Surface.Bush,
    };
    expect(Object.keys(forms)).toHaveLength(FORMS);
    for (const [name, number] of Object.entries({ ...forms, ...surfaces })) expect(constant(name), name).toBe(number);
  });
});

describe('formMesh', () => {
  const details = [Detail.Near, Detail.Middle, Detail.Far, Detail.Least, Detail.Shadow];
  const { shape, ranges } = formMesh();
  const index = shape.getIndex()!;
  const spot = shape.getAttribute('aSpot');
  const surfacesOf = ({ start, count }: { start: number; count: number }): Set<Surface> =>
    new Set(Array.from({ length: count }, (_, i) => spot.getZ(index.getX(start + i))));

  it('has one range after another, and only corners that exist', () => {
    expect(ranges).toHaveLength(details.length);
    let end = 0;
    for (const { start, count } of ranges) {
      expect(start).toBe(end);
      expect(count % 3).toBe(0);
      end = start + count;
    }
    expect(end).toBe(index.count);
    expect(spot.count).toBeLessThan(2 ** 16);
    expect(Math.max(...index.array)).toBe(spot.count - 1);
  });

  it('gets simpler with distance', () => {
    const [near, middle, far, least] = details.map((detail) => ranges[detail].count);
    expect(near).toBeGreaterThan(middle * 2);
    expect(middle).toBeGreaterThan(far);
    expect(far).toBeGreaterThan(least * 2);
    for (const surface of [Surface.Wall, Surface.Deck]) for (const range of ranges) expect(surfacesOf(range)).toContain(surface);
    expect(surfacesOf(ranges[Detail.Least])).not.toContain(Surface.Core);
  });

  it('casts the shadow of a parapet and not of a lid at its height', () => {
    expect(surfacesOf(ranges[Detail.Shadow])).toContain(Surface.Inside);
  });

  it('closes every wall: rows meet, and the way around ends where it began', () => {
    const ring = shape.getAttribute('aRing');
    const { start, count } = ranges[Detail.Middle];
    const ends = new Map<string, number>();
    for (let i = start; i < start + count; i += 3) {
      const corners = [0, 1, 2].map((k) => index.getX(i + k));
      if (corners.some((c) => spot.getZ(c) !== Surface.Wall)) continue;
      const keys = corners.map((c) => [ring.getX(c), ring.getY(c), ring.getZ(c).toFixed(4), ring.getW(c).toFixed(4), spot.getX(c).toFixed(4)].join().replaceAll('-0.0000', '0.0000'));
      for (let k = 0; k < 3; k++) {
        const edge = [keys[k], keys[(k + 1) % 3]].sort().join('|');
        ends.set(edge, (ends.get(edge) ?? 0) + 1);
      }
    }
    // Only the edges at the foot and under the roof belong to one triangle.
    const open = [...ends].filter(([, n]) => n === 1).map(([edge]) => edge);
    expect(open.length).toBeGreaterThan(8);
    expect(open.every((edge) => edge.split('|').every((key) => ['0.0000', '1.0000'].includes(key.split(',')[4])))).toBe(true);
    expect([...ends.values()].every((n) => n <= 2)).toBe(true);
  });
});

describe('small shapes', () => {
  it('share the corners of a ball', () => {
    for (const [detail, corners, faces] of [[0, 12, 20], [1, 42, 80]]) {
      const { points, triangles } = ball(detail);
      expect([points.length, triangles.length / 3]).toEqual([corners, faces]);
      for (const point of points) expect(Math.hypot(...point)).toBeCloseTo(1, 5);
    }
  });

  it('draw a car one unit long, high and wide', () => {
    const shape = carShape();
    shape.computeBoundingBox();
    const { min, max } = shape.boundingBox!;
    expect([min.x, max.x, min.y, max.y]).toEqual([-0.5, 0.5, 0, 1]);
    // The squares of the wheels stand out by a hair, and car.frag.glsl knows them by that.
    const wheels = 0.505;
    expect(max.z).toBeGreaterThan(wheels);
    expect(max.z).toBeLessThan(0.52);
    expect(min.z).toBeCloseTo(-max.z, 6);
    expect(carFragment).toContain(`abs(vBody.z) > ${wheels}`);
  });
});
