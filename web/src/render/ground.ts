import {
  BufferAttribute, BufferGeometry, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, IntType, Mesh,
  NoBlending, PlaneGeometry, ShapeUtils, Vector2, type RawShaderMaterial,
} from 'three';
import { coastline } from '../layout/furniture';
import type { CityLayout } from '../layout/treemap';
import type { City } from '../types';
import { unitBoxes } from './buildings';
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
const enum Layer { Base = 0, Road = 1, District = 2, Folder = 3, Lot = 4 }

/** Streets, blocks and plots as one instanced draw, then the shore and the sea. */
export class Ground {
  readonly meshes: Mesh[];

  constructor(city: City, layout: CityLayout, uniforms: Uniforms) {
    const F = city.fileCount;
    const K = layout.districts.length / 4;
    const folders = layout.folders.length / 4;
    const count = F + folders + 2 * K + 1;
    const rects = new Float32Array(count * 4);
    const layers = new Uint16Array(count * 2);
    const files = new Float32Array(count).fill(-1);
    // Top layer first: the depth test then rejects what lies beneath, so glassy ground blends only once.
    rects.set(layout.lots, 0);
    for (let i = 0; i < F; i++) {
      layers[i * 2] = Layer.Lot;
      layers[i * 2 + 1] = city.files.district[i];
      files[i] = i;
    }
    for (let i = 0; i < folders; i++) {
      rects.set(layout.folders.subarray((folders - 1 - i) * 4, (folders - i) * 4), (F + i) * 4);
      layers[(F + i) * 2] = Layer.Folder;
    }
    rects.set(layout.districts, (F + folders) * 4);
    for (let k = 0; k < K; k++) {
      layers[(F + folders + k) * 2] = Layer.District;
      const road = F + folders + K + k;
      const slab = layout.districts.subarray(k * 4, k * 4 + 4);
      if (slab[2] > 0) rects.set([slab[0], slab[1], slab[2] + STREET_HALF, slab[3] + STREET_HALF], road * 4);
      layers[road * 2] = Layer.Road;
    }

    rects.set([0, 0, layout.width / 2, layout.depth / 2], (count - 1) * 4);
    layers[(count - 1) * 2] = Layer.Base;

    const box = unitBoxes(1);
    const ground = new InstancedBufferGeometry();
    ground.setAttribute('position', new Float32BufferAttribute(box.position, 3));
    ground.setAttribute('normal', new Float32BufferAttribute(box.normal, 3));
    ground.setIndex(new BufferAttribute(box.index, 1));
    ground.setAttribute('aRect', new InstancedBufferAttribute(rects, 4));
    const layerAttribute = new InstancedBufferAttribute(layers, 2);
    layerAttribute.gpuType = IntType;
    ground.setAttribute('aLayer', layerAttribute);
    ground.setAttribute('aFile', new InstancedBufferAttribute(files, 1));
    ground.instanceCount = count;

    const sea = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2).scale(60_000, 1, 60_000).translate(0, SEA_LEVEL, 0);
    this.meshes = [
      this.mesh(ground, createMaterial(uniforms, { vertex: groundVertex, fragment: groundFragment, transparent: true }), Order.Ground),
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
