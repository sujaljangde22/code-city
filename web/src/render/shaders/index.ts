import atmosphere from './atmosphere.glsl?raw';
import common from './common.glsl?raw';
import depth from './depth.glsl?raw';
import leaves from './leaves.glsl?raw';
import light from './light.glsl?raw';
import massing from './massing.glsl?raw';
import state from './state.glsl?raw';

const chunks: Record<string, string> = { common, atmosphere, depth, leaves, light, massing, state };

/** Resolve `#include <chunk>` lines and add the precision header every shader here shares. */
export function glsl(source: string): string {
  const body = source.replace(/^#include <(\w+)>$/gm, (_, name: string) => {
    const chunk = chunks[name];
    if (chunk === undefined) throw new Error(`unknown shader chunk <${name}>`);
    return chunk;
  });
  return `precision highp float;\nprecision highp int;\n${body}`;
}
