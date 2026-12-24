import { describe, expect, it } from 'vitest';
import { syntheticCity } from '../../bench/synthetic';
import { CityBuilder, type BuiltCity, type BuiltDistrict } from '../../src/data/cityWorker';
import { SpatialGrid } from '../../src/layout/spatial';
import { districtName } from '../../src/render/labels';
import { FACADES } from '../../src/render/palette';
import { Governor, initialTier, TIERS } from '../../src/render/quality';
import { glsl } from '../../src/render/shaders';
import { NONE } from '../../src/types';
import { world } from './world';

describe('Governor', () => {
  const feed = (governor: Governor, frameMs: number, gpuMs: number | null, frames = 45): boolean => {
    let changed = false;
    for (let i = 0; i < frames; i++) changed = governor.frame(frameMs, gpuMs) || changed;
    return changed;
  };

  it('steps down when frames are slow, and never tries that tier again', () => {
    const governor = new Governor(3);
    expect(feed(governor, 30, 25)).toBe(true);
    expect(governor.level).toBe(2);
    feed(governor, 16.7, 2, 450);
    expect(governor.level).toBe(2);
  });

  it('steps up only when the GPU has room, not because the display caps the frame rate', () => {
    const governor = new Governor(2);
    expect(feed(governor, 16.7, null, 450)).toBe(false);
    expect(feed(governor, 16.7, 12, 450)).toBe(false);
    expect(feed(governor, 16.7, 3)).toBe(true);
    expect(governor.level).toBe(3);
  });

  it('ignores a few slow frames, hidden tabs and a busy CPU', () => {
    const governor = new Governor(3);
    for (let i = 0; i < 450; i++) governor.frame(i % 10 === 0 ? 60 : 16.7, 12);
    for (let i = 0; i < 90; i++) governor.frame(1000, 12);
    feed(governor, 40, 4, 90);
    expect(governor.level).toBe(3);
  });

  it('stays in range', () => {
    const governor = new Governor(initialTier(16_384, false));
    feed(governor, 90, 80, 900);
    expect(governor.level).toBe(0);
    expect(initialTier(2048, false)).toBe(0);
    expect(initialTier(16_384, true)).toBeLessThan(TIERS.length);
  });
});

describe('districtName', () => {
  const strings = ['', 'packages', 'a-rather-long-package-name', 'src', 'x'.repeat(50)];
  const city = {
    strings,
    dirs: { parent: Uint32Array.of(NONE, 0, 1, 2, 0), name: Uint32Array.of(0, 1, 2, 3, 4) },
    meta: { repo: { name: 'demo' } },
  } as unknown as Parameters<typeof districtName>[0];

  it('is the path, shortened from the left, and never too long', () => {
    expect(districtName(city, 1)).toBe('packages');
    expect(districtName(city, 2)).toBe('a-rather-long-package-name');
    expect(districtName(city, 3)).toBe('src');
    expect(districtName(city, 4)).toHaveLength(30);
    expect(districtName(city, 0)).toBe('demo (root)');
  });
});

describe('SpatialGrid', () => {
  it('finds exactly what a full search finds', () => {
    const { layout } = world(400);
    const grid = new SpatialGrid(layout.buildings, layout.width, layout.depth);
    const out = new Uint32Array(256);
    for (let i = 0; i < 200; i++) {
      const x = Math.sin(i * 1.3) * layout.width * 0.6;
      const z = Math.cos(i * 2.1) * layout.depth * 0.6;
      const reach = 1 + (i % 9) * 2;
      const found = new Set(out.subarray(0, grid.near(x, z, reach, out)));
      const wanted = new Set<number>();
      for (let f = 0; f < 400; f++) {
        const [cx, cz, hw, hd] = layout.buildings.subarray(f * 4, f * 4 + 4);
        if (Math.abs(x - cx) < hw + reach && Math.abs(z - cz) < hd + reach) wanted.add(f);
      }
      expect(found).toEqual(wanted);
    }
  });
});

describe('CityBuilder', () => {
  const city = syntheticCity({ files: 300, snapshots: 20 });

  it('answers for one district what the finished city says about it', () => {
    const builder = new CityBuilder();
    const whole = builder.handle({ type: 'build', city }) as BuiltCity;
    const k = 1;
    const firstFile = city.districts.firstFile[k];
    const count = city.districts.fileCount[k];
    const from = city.time.offsets[firstFile];
    const to = city.time.offsets[firstFile + count];
    const { snap, loc, complexity, functions } = city.time;
    const part = builder.handle({
      type: 'district',
      chunk: {
        district: k, firstFile,
        time: {
          offsets: city.time.offsets.slice(firstFile, firstFile + count + 1).map((o) => o - from),
          snap: snap.slice(from, to), loc: loc.slice(from, to), complexity: complexity.slice(from, to), functions: functions.slice(from, to),
        },
      },
    }) as BuiltDistrict;
    expect(part.rows).toBe(count);
    expect(part.ledges).toEqual(whole.ledges.slice(firstFile * 2, (firstFile + count) * 2));
    expect(part.tops).toEqual(whole.districtTops.slice(k * 20, (k + 1) * 20));
  });

  it('refuses a chunk of another city, and routes before there is one', () => {
    const builder = new CityBuilder();
    const partners = { files: new Uint32Array(0), masks: new Uint32Array(0) };
    expect(() => builder.handle({ type: 'routes', routes: { file: 0, outgoing: partners, incoming: partners } })).toThrow('no city');
    builder.handle({ type: 'build', city });
    const time = { offsets: Uint32Array.of(0, 1), snap: Uint8Array.of(99), loc: Uint32Array.of(1), complexity: Uint16Array.of(1), functions: Uint16Array.of(1) };
    expect(() => builder.handle({ type: 'district', chunk: { district: 0, firstFile: 0, time } })).toThrow();
  });
});

describe('shaders', () => {
  it('resolves includes, and names a missing one', () => {
    const source = glsl('#include <common>\nvoid main() {}');
    expect(source.match(/uint pcg\(uint v\)/g)).toHaveLength(1);
    expect(source).not.toContain('#include');
    expect(() => glsl('#include <nowhere>')).toThrow('nowhere');
  });
});

describe('FACADES', () => {
  it('has a distinct colour for every language', () => {
    const colors = FACADES.map((f) => f.color);
    expect(new Set(colors).size).toBe(colors.length);
    for (const color of colors) expect(color).toMatch(/^#[0-9a-f]{6}$/);
  });
});
