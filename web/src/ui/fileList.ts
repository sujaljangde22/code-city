import { formatInt } from '../app/format';
import type { CityModel } from '../app/model';
import { h, replaceChildren, setText } from './dom';

const SHORT_LIST = 6;

export interface Related { file: number; note: string }

/** Files that can be walked to. A long list opens on request; an empty one says why. */
export function createFileList(select: (file: number) => void) {
  const list = h('ul', { class: 'files' });
  const more = h('button', { class: 'link', type: 'button' });
  const none = h('p', { class: 'quiet' });
  let shown: string | null = null;
  return {
    element: h('div', {}, list, more, none),
    show(model: CityModel, files: Related[], snapshot: number, empty: string): void {
      const rows = files.map((row) => ({ ...row, path: model.pathAt(row.file, snapshot) }));
      none.hidden = rows.length > 0;
      setText(none, empty);
      // With the number: another file or city can have the same paths.
      const key = rows.map(({ file, path, note }) => `${file}\n${path}\n${note}`).join('\n');
      if (key === shown) return;
      shown = key;
      const render = (limit: number): void => {
        replaceChildren(list, ...rows.slice(0, limit).map(({ file, note, path }) => {
          const slash = path.lastIndexOf('/') + 1;
          return h(
            'li',
            {},
            h(
              'button',
              { class: 'files__row', type: 'button', title: path, onclick: () => select(file) },
              h('span', { class: 'files__name' }, path.slice(slash)),
              // Cut at its start when it is long: its end says where the file is.
              h('span', { class: 'files__dir' }, h('bdi', { dir: 'ltr' }, path.slice(0, Math.max(0, slash - 1)))),
              note !== '' && h('span', { class: 'files__note' }, note),
            ),
          );
        }));
        more.hidden = rows.length <= limit;
      };
      setText(more, `Show all ${formatInt(rows.length)}`);
      more.onclick = () => {
        const next = list.childElementCount;
        render(rows.length);
        list.children[next].querySelector('button')?.focus();
      };
      render(rows.length <= SHORT_LIST + 1 ? rows.length : SHORT_LIST);
    },
  };
}
