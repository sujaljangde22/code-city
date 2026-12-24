import { App } from '../app/app';
import { media } from '../app/media';
import { computed, effect } from '../app/signal';
import { decodeCity, decodeDistrict } from '../data/decode';
import { createApi } from '../net/api';
import type { ICityView } from '../types';
import { createFacts, createHelp } from './boards';
import { bindCameraKeys } from './cameraKeys';
import { h, setAttribute } from './dom';
import { createSign, createToolbar } from './hud';
import { createInspector } from './inspector';
import { createLegend } from './legend';
import { createAnnouncer, createContextLost, createHint, createReticle, createToast, createTooltip } from './overlays';
import { createSearch } from './search';
import { bindShortcuts } from './shortcuts';
import { createCaption, createStart } from './start';
import { createTimeline } from './timeline';
import { createUnsupported } from './unsupported';

/** Builds the page. The renderer loads beside it, so the start page can be used before the 3D code arrives. */
export async function mount(
  canvas: HTMLCanvasElement,
  root: HTMLElement,
  createView: (canvas: HTMLCanvasElement) => Promise<ICityView>,
): Promise<void> {
  const unsupported = (): void => {
    canvas.hidden = true;
    root.replaceChildren(createUnsupported());
  };
  if (!supportsWebGl2()) {
    unsupported();
    return;
  }
  const still = media('(prefers-reduced-motion: reduce)');
  const roomy = media('(min-width: 1200px) and (min-height: 700px)');
  // Walking needs a keyboard and a wide view.
  const small = media('(max-width: 700px)');
  const touch = media('(hover: none)');
  const canWalk = computed(() => !small.value && !touch.value);

  const view = createView(canvas);
  view.catch((error: unknown) => {
    console.error(error);
    unsupported();
  });
  const app = new App({
    api: createApi(),
    view,
    decodeCity,
    decodeDistrict,
    base: import.meta.env.BASE_URL,
    reducedMotion: () => still.peek(),
    canWalk: () => canWalk.peek(),
  });

  const hud = h(
    'div',
    { class: 'hud' },
    createSign(app),
    createToolbar(app, canWalk),
    createInspector(app),
    createLegend(app, () => roomy.peek()),
    createHint(app, () => canWalk.peek()),
    createTimeline(app),
  );
  root.append(
    createStart(app),
    createCaption(app),
    hud,
    createSearch(app),
    createFacts(app),
    createHelp(app, () => canWalk.peek()),
    createReticle(),
    createTooltip(app),
    createToast(app),
    createAnnouncer(app),
    createContextLost(app),
  );
  bindShortcuts(app);
  bindCameraKeys(app, canvas);

  effect(() => {
    const { kind } = app.screen.value;
    const exploring = kind === 'exploring';
    hud.hidden = !exploring;
    // On the start page the city is a backdrop: it moves by itself and takes no input.
    canvas.inert = !exploring && kind !== 'building';
    setAttribute(canvas.parentElement!, 'role', exploring && 'main');
    document.body.dataset.screen = kind;
  });
  effect(() => {
    document.body.classList.toggle('is-flying', app.flyover.value && app.screen.value.kind === 'exploring');
    document.body.classList.toggle('has-selection', app.selected.value !== null);
  });
  effect(() => {
    const model = app.model.value;
    const exploring = app.screen.value.kind === 'exploring';
    document.title = model && exploring ? `${model.repo} · Code City` : 'Code City';
    setAttribute(
      canvas,
      'aria-label',
      model ? `3D city of ${model.repo}. To select a building by name, use Find a file.` : null,
    );
  });

  await app.start();
}

function supportsWebGl2(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return gl !== null;
  } catch {
    return false;
  }
}
