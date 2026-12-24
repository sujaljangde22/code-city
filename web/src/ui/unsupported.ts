import { h } from './dom';
import { brand } from './start';

export function createUnsupported(): HTMLElement {
  return h(
    'main',
    { class: 'start scrolls' },
    h('header', { class: 'masthead' }, brand()),
    h(
      'div',
      { class: 'start__state' },
      h(
        'div',
        { class: 'card card--middle glass' },
        h('h1', { class: 'card__title' }, 'This browser cannot draw the city'),
        h('p', { class: 'card__text' }, 'Code City needs WebGL 2, and it is missing here.'),
        h(
          'ul',
          { class: 'start__fixes' },
          h('li', {}, 'Update the browser. Every current version of Chrome, Edge, Firefox and Safari has WebGL 2.'),
          h('li', {}, 'If it is up to date, turn on hardware acceleration in its settings and restart it.'),
          h('li', {}, 'On a remote desktop or a virtual machine, open this page on your own device instead.'),
        ),
      ),
    ),
  );
}
