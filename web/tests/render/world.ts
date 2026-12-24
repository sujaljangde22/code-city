import { syntheticCity } from '../../bench/synthetic';
import { SpatialGrid } from '../../src/layout/spatial';
import { layoutCity } from '../../src/layout/treemap';

/** A synthetic city, laid out, in which every building stands `height` metres tall. */
export function world(files: number, seed = 1) {
  const city = syntheticCity({ files, snapshots: 24, seed });
  const layout = layoutCity(city);
  const grid = new SpatialGrid(layout.buildings, layout.width, layout.depth);
  const height = (file: number): number => 8 + ((file * 37) % 60);
  return { city, layout, grid, height };
}
