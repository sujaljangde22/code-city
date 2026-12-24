import { App } from '../app/app';
import type { Screen } from '../app/machine';
import { media } from '../app/media';
import { computed, effect } from '../app/signal';
import { decodeCity, decodeDistrict } from '../data/decode';
import { createApi } from '../net/api';
import type { ICityView } from '../types';
import { createFacts, createHelp } from './boards';
import { bindCameraKeys } from './cameraKeys';
import { h, setAttribute } from './dom';
import { createGuide } from './guide';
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
    live: import.meta.env['VITE_STATIC'] !== 'true',
    reducedMotion: () => still.peek(),
    canWalk: () => canWalk.peek(),
  });

  const hud = h(
    'div',
    { class: 'hud' },
    createSign(app),
    createToolbar(app, canWalk),
    createGuide(app),
    createInspector(app),
    createLegend(app),
    createHint(app, canvas, () => canWalk.peek()),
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
    const exploring = app.screen.value.kind === 'exploring';
    const { activeElement: active } = document;
    // What was pressed to get here has gone with its screen. Reading goes on at the new heading, or in the city.
    if (active === document.body || active?.checkVisibility()) return;
    const heading = [...root.querySelectorAll('h1')].find((element) => element.checkVisibility());
    if (exploring || !heading) canvas.focus();
    else {
      heading.tabIndex = -1;
      heading.focus();
    }
  });
  effect(() => {
    document.body.classList.toggle('is-flying', app.flyover.value && app.screen.value.kind === 'exploring');
    document.body.classList.toggle('has-selection', app.selected.value !== null);
  });
  effect(() => {
    document.title = pageTitle(app.screen.value);
  });
  effect(() => {
    const model = app.model.value;
    setAttribute(
      canvas,
      'aria-label',
      model ? `3D city of ${model.repo}. To select a building by name, use Find a file.` : null,
    );
  });

  await app.start();
}

/** The progress of an analysis is in the title, for those who wait in another tab. */
function pageTitle(screen: Screen): string {
  const { kind } = screen;
  if (kind === 'landing') return 'Code City: a repo’s history as a city at night';
  const { owner, name } = kind === 'failed' ? screen.failure.repo : screen.repo;
  return `${kind === 'building' ? `${Math.floor(screen.progress * 100)}% ` : ''}${owner}/${name} · Code City`;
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
