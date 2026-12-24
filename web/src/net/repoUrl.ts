export interface RepoRef { owner: string; name: string }
export type ParsedRepo = { ok: true; repo: RepoRef } | { ok: false; message: string };

// The same rules as backend/src/codecity/server/repo.py.
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const NAME = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/;

export const isRepo = (owner: string, name: string): boolean =>
  OWNER.test(owner) && NAME.test(name) && name !== '.' && !name.includes('..') && !name.endsWith('.git');

export const repoUrl = (repo: RepoRef): string => `https://github.com/${repo.owner}/${repo.name}`;

export const sameRepo = (a: RepoRef, b: RepoRef): boolean =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

const fail = (message: string): ParsedRepo => ({ ok: false, message });

/** Accepts what people paste: a browser URL at any depth, a clone URL, or `owner/repo`. */
export function parseRepo(input: string): ParsedRepo {
  const text = input.trim();
  if (text === '') return fail('Enter a GitHub repo, for example pallets/flask.');
  if (/\s/.test(text)) return fail('A repo address has no spaces in it. Try the form owner/repo.');

  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/i.exec(text);
  const web = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?::\d+)?(?:\/(.*))?$/i.exec(text);
  const isUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let path = text;
  if (ssh ?? (web && (isUrl || web[2] === undefined || web[2].includes('/') || /github/i.test(web[1])))) {
    const host = (ssh ?? web)![1].toLowerCase();
    if (host === 'gist.github.com') return fail('That is a gist. Code City needs a full repo, like github.com/owner/repo.');
    if (host !== 'github.com' && host !== 'www.github.com') {
      return fail(`Only public repos on github.com can be built, and this address points to ${host}.`);
    }
    path = (ssh ?? web)![2] ?? '';
  } else if (isUrl) {
    return fail('Only https://github.com addresses can be built.');
  }

  const [owner = '', rawName = ''] = path.replace(/[?#].*$/, '').replace(/^\/+/, '').split('/');
  const name = rawName.replace(/\.git$/i, '');
  if (owner === '') return fail('Add the owner and the repo name, like github.com/owner/repo.');
  if (name === '') return fail(`“${owner}” is only the owner. Add the repo name, like ${owner}/repo.`);
  if (!isRepo(owner, name)) return fail(`“${owner}/${name}” is not a name GitHub allows. Check it for typos.`);
  return { ok: true, repo: { owner, name } };
}
