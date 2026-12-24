import { h } from './dom';
import { plate } from './start';

export function createUnsupported(): HTMLElement {
  return h(
    'main',
    { class: 'start' },
    h(
      'div',
      {},
      plate('Code City', 'h1', 'plate--wordmark'),
      h('p', { class: 'start__lead' }, 'This browser cannot draw the city, because it has no WebGL 2.'),
      h('ul', { class: 'start__fixes' },
        h('li', {}, 'Update the browser. Every current version of Chrome, Edge, Firefox and Safari has WebGL 2.'),
        h('li', {}, 'If it is up to date, turn on hardware acceleration in its settings and restart it.'),
        h('li', {}, 'On a remote desktop or a virtual machine, open this page on your own device instead.'),
      ),
    ),
  );
}
