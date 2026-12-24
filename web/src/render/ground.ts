import {
  BufferAttribute, BufferGeometry, Float32BufferAttribute, InstancedInterleavedBuffer, Mesh, NoBlending, PlaneGeometry, ShapeUtils, Vector2,
  type RawShaderMaterial,
} from 'three';
import { coastline } from '../layout/furniture';
import type { CityLayout } from '../layout/treemap';
import type { City } from '../types';
import { unitBoxes } from './buildings';
import { instancesOf, quadsOf, type Fields } from './instances';
import { createMaterial } from './material';
import { Order } from './order';
import groundFragment from './shaders/ground.frag.glsl?raw';
import groundVertex from './shaders/ground.vert.glsl?raw';
import landFragment from './shaders/land.frag.glsl?raw';
import landVertex from './shaders/land.vert.glsl?raw';
import waterFragment from './shaders/water.frag.glsl?raw';
import type { Uniforms } from './uniforms';

const STREET_HALF = 8;
const SEA_LEVEL = -3.5;
/** x, z, half sizes, layer, district, file. */
const STRIDE = 7;
const FIELDS: Fields = [['aRect', 0, 4], ['aLayer', 4, 2], ['aFile', 6, 1]];
const enum Layer { Base = 0, Road = 1, District = 2, Folder = 3, Lot = 4 }

/** Streets, blocks and plots as one instanced draw, then the shore and the sea. */
export class Ground {
  readonly meshes: Mesh[];

  constructor(city: City, layout: CityLayout, uniforms: Uniforms) {
    const F = city.fileCount;
    const K = layout.districts.length / 4;
    const folders = layout.folders.length / 4;
    // Top layer first: the depth test then rejects what lies beneath, so glassy ground blends only once.
    const slabs: number[][] = [];
    const add = (rects: Float32Array, i: number, layer: Layer, wider = 0, district = 0, file = -1): number =>
      slabs.push([rects[i * 4], rects[i * 4 + 1], rects[i * 4 + 2] + wider, rects[i * 4 + 3] + wider, layer, district, file]);
    for (let i = 0; i < F; i++) add(layout.lots, i, Layer.Lot, 0, city.files.district[i], i);
    for (let i = folders - 1; i >= 0; i--) add(layout.folders, i, Layer.Folder);
    for (let k = 0; k < K; k++) add(layout.districts, k, Layer.District);
    for (let k = 0; k < K; k++) add(layout.districts, k, Layer.Road, layout.districts[k * 4 + 2] > 0 ? STREET_HALF : 0);
    add(Float32Array.of(0, 0, layout.width / 2, layout.depth / 2), 0, Layer.Base);
    const paved = Float32Array.from(slabs.flat());

    const box = unitBoxes(1);
    const walls = new BufferGeometry();
    walls.setAttribute('position', new Float32BufferAttribute(box.position, 3));
    walls.setAttribute('normal', new Float32BufferAttribute(box.normal, 3));
    walls.setIndex(new BufferAttribute(box.index.slice(6), 1)); // without the top, which is the first face
    const tops = quadsOf(box.position.subarray(0, 12), paved, STRIDE, FIELDS);
    const up = Float32Array.from({ length: tops.getAttribute('position').count * 3 }, (_, i) => (i % 3 === 1 ? 1 : 0));
    tops.setAttribute('normal', new BufferAttribute(up, 3));
    const paving = createMaterial(uniforms, { vertex: groundVertex, fragment: groundFragment, transparent: true });

    const sea = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2).scale(60_000, 1, 60_000).translate(0, SEA_LEVEL, 0);
    this.meshes = [
      this.mesh(tops, paving, Order.Ground),
      // Only a district's kerb is high enough to see from the side; the others are an edge in ground.frag.glsl.
      this.mesh(instancesOf(walls, new InstancedInterleavedBuffer(paved, STRIDE), FIELDS, F + folders, K), paving, Order.Ground),
      this.mesh(landGeometry(coastline(layout.width, layout.depth).map(([x, z]) => new Vector2(x, z))), createMaterial(uniforms, { vertex: landVertex, fragment: landFragment, transparent: true }), Order.Land),
      this.mesh(sea, createMaterial(uniforms, { vertex: landVertex, fragment: waterFragment, transparent: true, blending: NoBlending }), Order.Water),
    ];
  }

  private mesh(geometry: BufferGeometry, material: RawShaderMaterial, order: Order): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = order;
    return mesh;
  }

  dispose(): void {
    for (const mesh of this.meshes) {
      mesh.geometry.dispose();
      (mesh.material as RawShaderMaterial).dispose();
    }
  }
}

/** The land's flat top just below street level, and the quay wall down into the water. */
function landGeometry(outline: Vector2[]): BufferGeometry {
  const n = outline.length;
  const top = -0.05;
  const position: number[] = [];
  const normal: number[] = [];
  for (const p of outline) {
    position.push(p.x, top, p.y);
    normal.push(0, 1, 0);
  }
  const index = ShapeUtils.triangulateShape(outline, []).flatMap(([a, b, c]) => [a, c, b]);
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % n];
    const v = position.length / 3;
    const length = p.distanceTo(q);
    const nx = (q.y - p.y) / length;
    const nz = -(q.x - p.x) / length;
    position.push(p.x, top, p.y, q.x, top, q.y, q.x, SEA_LEVEL - 1, q.y, p.x, SEA_LEVEL - 1, p.y);
    for (let k = 0; k < 4; k++) normal.push(nx, 0, nz);
    index.push(v, v + 1, v + 2, v, v + 2, v + 3);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3));
  geometry.setIndex(index);
  return geometry;
}
