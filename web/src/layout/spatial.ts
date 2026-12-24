/** Uniform grid over building footprints, for collision. Buildings never move, so it is built once. */
export class SpatialGrid {
  private readonly columns: number;
  private readonly rows: number;
  private readonly starts: Uint32Array;
  private readonly items: Uint32Array;

  constructor(private readonly rects: Float32Array, private readonly width: number, private readonly depth: number, private readonly cell = 24) {
    this.columns = Math.max(1, Math.ceil(width / cell));
    this.rows = Math.max(1, Math.ceil(depth / cell));
    this.starts = new Uint32Array(this.columns * this.rows + 1);
    const count = rects.length / 4;
    for (let i = 0; i < count; i++) this.visit(i, (c) => this.starts[c + 1]++);
    for (let c = 0; c < this.starts.length - 1; c++) this.starts[c + 1] += this.starts[c];
    this.items = new Uint32Array(this.starts[this.starts.length - 1]);
    const cursor = this.starts.slice();
    for (let i = 0; i < count; i++) this.visit(i, (c) => (this.items[cursor[c]++] = i));
  }

  private column = (x: number): number => Math.min(this.columns - 1, Math.max(0, Math.floor((x + this.width / 2) / this.cell)));
  private row = (z: number): number => Math.min(this.rows - 1, Math.max(0, Math.floor((z + this.depth / 2) / this.cell)));

  private visit(i: number, each: (cell: number) => void): void {
    const r = this.rects;
    const o = i * 4;
    const c1 = this.column(r[o] + r[o + 2]);
    const r1 = this.row(r[o + 1] + r[o + 3]);
    for (let z = this.row(r[o + 1] - r[o + 3]); z <= r1; z++) {
      for (let x = this.column(r[o] - r[o + 2]); x <= c1; x++) each(z * this.columns + x);
    }
  }

  /** Write the files whose footprint comes within `reach` of the point into `out`; returns how many. May repeat a file. */
  near(x: number, z: number, reach: number, out: Uint32Array): number {
    let n = 0;
    const r = this.rects;
    const c1 = this.column(x + reach);
    const r1 = this.row(z + reach);
    for (let row = this.row(z - reach); row <= r1; row++) {
      for (let column = this.column(x - reach); column <= c1; column++) {
        const cell = row * this.columns + column;
        for (let k = this.starts[cell]; k < this.starts[cell + 1] && n < out.length; k++) {
          const o = this.items[k] * 4;
          if (Math.abs(x - r[o]) < r[o + 2] + reach && Math.abs(z - r[o + 1]) < r[o + 3] + reach) out[n++] = this.items[k];
        }
      }
    }
    return n;
  }
}

/**
 * Push a walker of `radius` out of every standing building, sliding along walls. Two passes settle corners.
 * Changes `at` (x, z) in place.
 */
export function collide(
  at: Float64Array, radius: number, rects: Float32Array, grid: SpatialGrid, stands: (file: number) => boolean, scratch: Uint32Array,
): void {
  for (let pass = 0; pass < 2; pass++) {
    const count = grid.near(at[0], at[1], radius, scratch);
    for (let i = 0; i < count; i++) {
      const file = scratch[i];
      const o = file * 4;
      const dx = at[0] - rects[o];
      const dz = at[1] - rects[o + 1];
      const px = rects[o + 2] + radius - Math.abs(dx);
      const pz = rects[o + 3] + radius - Math.abs(dz);
      if (px <= 0 || pz <= 0 || !stands(file)) continue;
      if (px < pz) at[0] += dx < 0 ? -px : px;
      else at[1] += dz < 0 ? -pz : pz;
    }
  }
}
