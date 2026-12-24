import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeCity, decodeDistrict, FormatError } from '../../src/data/decode';
import { NONE } from '../../src/types';

const load = (name: string): ArrayBuffer => {
  const file = readFileSync(new URL(`./${name}.ccty`, import.meta.url));
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
};
const sectionEntry = (buffer: ArrayBuffer, tag: string): number => {
  const view = new DataView(buffer);
  for (let at = 16; at < 16 + 16 * view.getUint32(12, true); at += 16) {
    if (String.fromCharCode(...new Uint8Array(buffer, at, 4)) === tag) return at;
  }
  throw new Error(`no ${tag}`);
};
const sectionStart = (buffer: ArrayBuffer, tag: string): number => new DataView(buffer).getUint32(sectionEntry(buffer, tag) + 4, true);

describe('a container written by the Python engine', () => {
  const buffer = load('full');
  const city = decodeCity(buffer);

  it('keeps every column', () => {
    expect(city.partial).toBe(false);
    expect(city.fileCount).toBe(5);
    expect(city.snapshotCount).toBe(3);
    expect([...city.snapshots.time]).toEqual([1_500_000_000, 1_600_000_000, 1_700_000_000]);
    expect([...city.snapshots.sha.subarray(20, 23)]).toEqual([20, 21, 22]);
    expect([...city.dirs.parent]).toEqual([NONE, 0, 0]);
    expect([...city.districts.fileCount]).toEqual([1, 4]);
    expect([...city.files.maxBytes]).toEqual([900, 4_000_000_000, 0, 5120, 77]);
    expect([...city.files.lang]).toEqual([15, 1, 1, 3, 2]);
    expect([...city.time.loc]).toEqual([40, 100, 250, 90, 10, NONE, 300, 0]);
    expect([...city.heat.churn]).toEqual([150, 4_000_000_000, 300]);
    expect([...city.authors.distinct]).toEqual([1, 9, 1, 1, 1]);
    expect([...city.imports.to]).toEqual([0, 2]);
    expect([...city.coupling.kind]).toEqual([1]);
  });

  it('decodes non-ASCII strings and JSON', () => {
    expect([...city.files.name].map((s) => city.strings[s])).toEqual(['guide.md', 'app.py', 'naïve_ünïcode.py', 'util.ts', '日本語.js']);
    expect(city.meta.warnings).toEqual(['ünïcode warning']);
    expect([...city.paths.path].map((s) => city.strings[s])).toEqual(['src/old_app.py', 'src/app.py']);
  });

  it('saturates u16 and keeps NaN as "not scored"', () => {
    expect(city.time.complexity[2]).toBe(65_535);
    expect([...city.prediction!]).toEqual([NaN, 0.75, NaN, 0.125, 0]);
  });

  it('does not copy', () => {
    expect(city.files.maxBytes.buffer).toBe(buffer);
    expect(city.time.loc.buffer).toBe(buffer);
  });
});

describe('streaming chunks', () => {
  it('reads a skeleton with empty history', () => {
    const city = decodeCity(load('skeleton'));
    expect(city.partial).toBe(true);
    expect([...city.time.offsets]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(city.prediction).toBeNull();
    expect(city.imports.src).toHaveLength(0);
  });

  it('reads a district', () => {
    const chunk = decodeDistrict(load('district'));
    expect(chunk).toMatchObject({ district: 1, firstFile: 1 });
    expect([...chunk.time.offsets]).toEqual([0, 3, 5, 6, 7]);
    expect(chunk.time.loc[4]).toBe(NONE);
  });

  it('rejects a full city as a district', () => {
    expect(() => decodeDistrict(load('full'))).toThrow(/full city/);
  });
});

describe('malformed input', () => {
  const broken = (change: (view: DataView, buffer: ArrayBuffer) => void): (() => unknown) => {
    const buffer = load('full');
    change(new DataView(buffer), buffer);
    return () => decodeCity(buffer);
  };

  it('explains a wrong magic, version and truncation', () => {
    expect(broken((v) => v.setUint8(0, 0x50))).toThrow(/wrong magic/);
    expect(broken((v) => v.setUint16(4, 2, true))).toThrow(/version 2/);
    expect(() => decodeCity(new ArrayBuffer(3))).toThrow(FormatError);
    expect(() => decodeCity(load('full').slice(0, 600))).toThrow(/out of bounds/);
  });

  it('accepts a newer minor version and ignores unknown sections', () => {
    const buffer = load('full');
    const view = new DataView(buffer);
    view.setUint16(6, 9, true);
    new Uint8Array(buffer).set(new TextEncoder().encode('XTRA'), sectionEntry(buffer, 'COUP'));
    expect(decodeCity(buffer).coupling.a).toHaveLength(0);
  });

  it.each([
    ['a missing section', (v: DataView, b: ArrayBuffer) => v.setUint32(sectionEntry(b, 'FILE'), 0, true), /FILE: missing/],
    ['a misaligned section', (v: DataView, b: ArrayBuffer) => v.setUint32(sectionEntry(b, 'TIME') + 4, 17, true), /TIME: section out of bounds/],
    ['too many rows', (v: DataView, b: ArrayBuffer) => v.setUint32(sectionEntry(b, 'IMPT') + 12, 1e6, true), /IMPT: column out of bounds/],
    ['decreasing offsets', (v: DataView, b: ArrayBuffer) => v.setUint32(sectionStart(b, 'TIME') + 4, 9, true), /TIME: offsets decrease/],
    ['a string index out of range', (v: DataView, b: ArrayBuffer) => v.setUint32(sectionStart(b, 'FILE'), 999, true), /FILE.name: index 999/],
    ['an import of a missing file', (v: DataView, b: ArrayBuffer) => v.setUint32(sectionStart(b, 'IMPT'), 5, true), /IMPT.src: index 5/],
    ['a directory cycle', (v: DataView, b: ArrayBuffer) => v.setUint32(sectionStart(b, 'DIRS') + 4, 1, true), /DIRS: bad parent/],
    ['a gap between districts', (v: DataView, b: ArrayBuffer) => v.setUint32(sectionStart(b, 'DIST') + 12, 2, true), /not contiguous/],
  ])('rejects %s', (_, change, message) => {
    expect(broken(change)).toThrow(message);
  });

  it('never throws anything but FormatError, whatever byte is wrong', () => {
    const original = new Uint8Array(load('full'));
    for (let i = 0; i < original.length; i++) {
      const copy = original.slice();
      copy[i] ^= 0xff;
      try {
        decodeCity(copy.buffer);
      } catch (error) {
        expect(error, `byte ${i}`).toBeInstanceOf(FormatError);
      }
    }
  });
});
