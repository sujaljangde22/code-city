import { CityBuilder, type Request, type Result } from './cityWorker';

const builder = new CityBuilder();

function buffers(value: unknown, found = new Set<ArrayBuffer>()): Set<ArrayBuffer> {
  if (ArrayBuffer.isView(value)) found.add(value.buffer as ArrayBuffer);
  else if (typeof value === 'object' && value !== null) for (const inner of Object.values(value)) buffers(inner, found);
  return found;
}

self.onmessage = ({ data }: MessageEvent<{ id: number; request: Request }>): void => {
  try {
    const result: Result = builder.handle(data.request);
    // The layout stays here for routing, so a build is cloned; everything else moves.
    const transfer = data.request.type === 'build' ? [(result as { table: Uint32Array }).table.buffer as ArrayBuffer] : [...buffers(result)];
    self.postMessage({ id: data.id, result }, { transfer });
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
};
