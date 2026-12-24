import { BufferGeometry, Float32BufferAttribute, InstancedInterleavedBuffer, Mesh, type InstancedBufferGeometry, type RawShaderMaterial, type Vector3 } from 'three';
import type { BuiltCity } from '../data/cityWorker';
import { blocksOf, distanceTo, type Blocks } from '../layout/blocks';
import { CAR_STRIDE, TREE_STRIDE } from '../layout/life';
import { blockGeometries, instancesOf } from './instances';
import { createMaterial } from './material';
import { Order } from './order';
import carFragment from './shaders/car.frag.glsl?raw';
import carVertex from './shaders/car.vert.glsl?raw';
import depthFragment from './shaders/depth.frag.glsl?raw';
import treeFragment from './shaders/tree.frag.glsl?raw';
import treeVertex from './shaders/tree.vert.glsl?raw';
import { ball, carShape, indexOf, trunkShape, type Point } from './shapes';
import type { Uniforms } from './uniforms';

/** No tree is taller, in metres. */
const TREETOP = 17;
/** How round a crown is up to how many metres away, and whether it is close enough to see that it stands on a trunk. */
const CROWNS = [
  { within: 70, detail: 3, trunk: 7 },
  { within: 500, detail: 1, trunk: 4 },
  { within: Infinity, detail: 0, trunk: 0 },
] as const;

/** Trees and traffic, see layout/life.ts. Where a car is follows from the clock, so nothing is simulated or uploaded. */
export class Life {
  readonly trees: Mesh[];
  readonly cars: Mesh;
  /** The trees again, for the shadow map. */
  readonly shades: Mesh[];
  private readonly crowns: InstancedBufferGeometry[];
  private readonly blocks: Blocks;
  /** Where the triangles of each of the CROWNS are. */
  private readonly ranges: { start: number; count: number }[] = [];

  constructor({ layout, trees, cars }: BuiltCity, uniforms: Uniforms) {
    this.blocks = blocksOf(trees.length / TREE_STRIDE, (tree, out) => {
      const [x, z, radius] = trees.subarray(tree * TREE_STRIDE);
      out.set([x, z, radius * 1.3, radius * 1.3]);
    }, layout.width, layout.depth);
    const sorted = new Float32Array(trees.length);
    this.blocks.order.forEach((tree, slot) => sorted.set(trees.subarray(tree * TREE_STRIDE, (tree + 1) * TREE_STRIDE), slot * TREE_STRIDE));
    const points: Point[] = [];
    const triangles: number[] = [];
    for (const { detail, trunk } of CROWNS) {
      const start = triangles.length;
      for (const part of [ball(detail), trunkShape(trunk)]) {
        triangles.push(...part.triangles.map((corner) => points.length + corner));
        points.push(...part.points);
      }
      this.ranges.push({ start, count: triangles.length - start });
    }
    const crown = new BufferGeometry();
    crown.setAttribute('position', new Float32BufferAttribute(points.flat(), 3));
    crown.setIndex(indexOf(triangles));
    this.crowns = blockGeometries(crown, new InstancedInterleavedBuffer(sorted, TREE_STRIDE), [['aTree', 0, 4]], this.blocks, () => TREETOP);
    const leaves = createMaterial(uniforms, { vertex: treeVertex, fragment: treeFragment });
    const shade = createMaterial(uniforms, { vertex: treeVertex, fragment: depthFragment, colorWrite: false });
    this.trees = this.crowns.map((geometry) => place(new Mesh(geometry, leaves)));
    this.shades = this.crowns.map((geometry) => place(new Mesh(geometry, shade)));

    const traffic = instancesOf(carShape(), new InstancedInterleavedBuffer(cars, CAR_STRIDE), [['aLane', 0, 4], ['aCar', 4, 3]]);
    this.cars = place(new Mesh(traffic, createMaterial(uniforms, { vertex: carVertex, fragment: carFragment })));
    this.cars.frustumCulled = false; // a car may be anywhere on its lane
  }

  get meshes(): Mesh[] {
    return [...this.trees, this.cars];
  }

  /** Choose how round the crowns are for an eye, or one plain shape for the light. Nothing is drawn where `bare`. */
  face(eye: Vector3 | null, bare: boolean): void {
    this.crowns.forEach((geometry, block) => {
      const away = eye ? distanceTo(this.blocks, block, eye, TREETOP) : Infinity;
      const { start, count } = this.ranges[CROWNS.findIndex(({ within }) => away <= within)];
      geometry.setDrawRange(start, count);
    });
    for (const mesh of this.meshes) mesh.visible = !bare;
  }

  dispose(): void {
    for (const mesh of [...this.meshes, ...this.shades]) {
      mesh.geometry.dispose();
      (mesh.material as RawShaderMaterial).dispose();
    }
  }
}

function place(mesh: Mesh): Mesh {
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = Order.Life;
  return mesh;
}
