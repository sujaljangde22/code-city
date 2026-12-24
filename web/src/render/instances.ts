import {
  BufferAttribute, BufferGeometry, InstancedBufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, Sphere, Vector3, type InstancedInterleavedBuffer,
} from 'three';
import { BOUNDS_STRIDE, type Blocks } from '../layout/blocks';

/** Name, first value and number of values of each attribute within one instance. */
export type Fields = readonly (readonly [name: string, offset: number, size: number])[];

/** The instances `first` .. `first + count - 1` of a buffer that several geometries share, each a copy of `shape`. */
export function instancesOf(shape: BufferGeometry, buffer: InstancedInterleavedBuffer, fields: Fields, first = 0, count = buffer.count): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  for (const name in shape.attributes) geometry.setAttribute(name, shape.getAttribute(name));
  geometry.setIndex(shape.index);
  for (const [name, offset, size] of fields) geometry.setAttribute(name, new InterleavedBufferAttribute(buffer, size, first * buffer.stride + offset));
  geometry.instanceCount = count;
  return geometry;
}

/**
 * One flat rectangle per instance, written out corner by corner. Starting an instance costs a GPU about as much as dozens
 * of corners, and a processor that stands in for one far more, so instancing something this small is a loss.
 */
export function quadsOf(corners: Float32Array, instances: Float32Array, stride: number, fields: Fields): BufferGeometry {
  const count = instances.length / stride;
  const wide = 3 + stride;
  const data = new Float32Array(count * 4 * wide);
  const index = new Uint32Array(count * 6);
  for (let i = 0; i < count; i++) {
    const instance = instances.subarray(i * stride, (i + 1) * stride);
    for (let corner = 0; corner < 4; corner++) {
      const at = (i * 4 + corner) * wide;
      for (let k = 0; k < 3; k++) data[at + k] = corners[corner * 3 + k];
      data.set(instance, at + 3);
    }
    index.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
  }
  const buffer = new InterleavedBuffer(data, wide);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new InterleavedBufferAttribute(buffer, 3, 0));
  for (const [name, offset, size] of fields) geometry.setAttribute(name, new InterleavedBufferAttribute(buffer, size, 3 + offset));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

/** One geometry per block, with the sphere three.js culls it by. `top` is how high the block reaches in metres. */
export function blockGeometries(
  shape: BufferGeometry, buffer: InstancedInterleavedBuffer, fields: Fields, blocks: Blocks, top: (block: number) => number,
): InstancedBufferGeometry[] {
  return Array.from({ length: blocks.starts.length - 1 }, (_, b) => {
    const geometry = instancesOf(shape, buffer, fields, blocks.starts[b], blocks.starts[b + 1] - blocks.starts[b]);
    const [x0, z0, x1, z1] = blocks.bounds.subarray(b * BOUNDS_STRIDE, (b + 1) * BOUNDS_STRIDE);
    const height = top(b);
    geometry.boundingSphere = new Sphere(new Vector3((x0 + x1) / 2, height / 2, (z0 + z1) / 2), Math.hypot(x1 - x0, height, z1 - z0) / 2);
    return geometry;
  });
}
