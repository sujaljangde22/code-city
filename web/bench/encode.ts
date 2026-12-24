/** A CCTY writer for benchmarks, so that decoding synthetic cities costs what decoding real ones does. */
import type { City } from '../src/types';

type Column = Uint8Array | Uint16Array | Uint32Array | Float32Array;
const pad4 = (n: number): number => Math.ceil(n / 4) * 4;

export function encodeCity(city: City): ArrayBuffer {
  const text = new TextEncoder();
  const encoded = city.strings.map((s) => text.encode(s));
  const starts = new Uint32Array(encoded.length + 1);
  encoded.forEach((bytes, i) => (starts[i + 1] = starts[i] + bytes.length));
  const blob = new Uint8Array(starts[encoded.length]);
  encoded.forEach((bytes, i) => blob.set(bytes, starts[i]));

  const { snapshots, dirs, districts, files, time, heat, authors, imports, coupling, paths, prediction } = city;
  const F = city.fileCount;
  const sections: [string, number, Column[]][] = [
    ['META', 1, [text.encode(JSON.stringify(city.meta))]],
    ['STRS', encoded.length, [starts, blob]],
    ['SNAP', city.snapshotCount, [snapshots.time, snapshots.mainlineIndex, snapshots.sha]],
    ['DIRS', dirs.parent.length, [dirs.parent, dirs.name]],
    ['DIST', districts.dir.length, [districts.dir, districts.firstFile, districts.fileCount]],
    ['FILE', F, [files.name, files.dir, files.maxBytes, files.district, files.lang, files.flags]],
    ['TIME', F, [time.offsets, time.snap, time.loc, time.complexity, time.functions]],
    ['HEAT', F, [heat.offsets, heat.snap, heat.churn, heat.commits, heat.fixes]],
    ['AUTH', F, [authors.offsets, authors.author, authors.commits, authors.distinct]],
    ['IMPT', imports.src.length, [imports.src, imports.dst, imports.from, imports.to]],
    ['COUP', coupling.a.length, [coupling.a, coupling.b, coupling.together, coupling.strength, coupling.kind]],
    ['PATH', F, [paths.offsets, paths.snap, paths.path]],
  ];
  if (prediction) sections.push(['PRED', F, [prediction]]);

  const lengths = sections.map(([, , columns]) => columns.reduce((sum, c) => sum + pad4(c.byteLength), 0));
  let offset = 16 + 16 * sections.length;
  const buffer = new ArrayBuffer(offset + lengths.reduce((a, b) => a + b, 0));
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  bytes.set(text.encode('CCTY'));
  view.setUint16(4, 1, true);
  view.setUint32(8, city.partial ? 1 : 0, true);
  view.setUint32(12, sections.length, true);
  sections.forEach(([tag, rows, columns], i) => {
    const at = 16 + 16 * i;
    bytes.set(text.encode(tag), at);
    view.setUint32(at + 4, offset, true);
    // META is JSON: its true length matters, because padding would not parse.
    view.setUint32(at + 8, tag === 'META' ? columns[0].byteLength : lengths[i], true);
    view.setUint32(at + 12, rows, true);
    for (const column of columns) {
      bytes.set(new Uint8Array(column.buffer, column.byteOffset, column.byteLength), offset);
      offset += pad4(column.byteLength);
    }
  });
  return buffer;
}
