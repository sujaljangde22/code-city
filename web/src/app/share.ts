import type { CameraState } from '../types';
import { isRepo, type RepoRef } from '../net/repoUrl';

/**
 * Everything a shared link restores, kept in the URL fragment:
 *   #1/pallets/flask/<head sha, base64url>?e=0.2.0&t=57&d=20190314&c=o,1.5,80,3,0,0,0&f=src/flask/app.py
 * `e` is the engine version: another one can lay the same commit out differently. `t` is the exact position on
 * the timeline of that build. `d` is its date, for when the build is gone and snapshot numbers no longer match.
 * `n` tells files apart that had the same path at different times; it is left out for the usual one.
 */
export interface ShareState {
  owner: string;
  name: string;
  sha: string | null;
  engine: string | null;
  snapshot: number | null;
  /** Unix seconds, day precision. */
  date: number | null;
  camera: CameraState | null;
  file: string | null;
  /** Which of the files with that path: see `CityModel.findByPath`. */
  nth: number;
}

/** A link that names no engine opens whichever build of the commit there is. */
export type ShareLink = Omit<ShareState, 'engine' | 'nth'> & Partial<Pick<ShareState, 'engine' | 'nth'>>;

/** A link to a city as a whole. */
export const plainLink = ({ owner, name }: RepoRef): ShareLink => ({
  owner, name, sha: null, snapshot: null, date: null, camera: null, file: null,
});

export type DecodedLink = { ok: true; state: ShareState; damaged: boolean } | { ok: false; reason: 'none' | 'version' | 'malformed' };

const VERSION = '1';
const LIMIT = 1e6;

export function encodeShare(state: ShareLink): string {
  const { engine = null, nth = 0 } = state;
  const path = [VERSION, state.owner, state.name];
  if (state.sha) path.push(hexToBase64Url(state.sha));
  const query: string[] = [];
  if (engine !== null) query.push(`e=${encodeURIComponent(engine)}`);
  if (state.snapshot !== null) query.push(`t=${short(state.snapshot)}`);
  if (state.date !== null) query.push(`d=${new Date(state.date * 1000).toISOString().slice(0, 10).replaceAll('-', '')}`);
  if (state.camera) {
    const { mode, position, target } = state.camera;
    query.push(`c=${mode === 'orbit' ? 'o' : 'w'},${[...position, ...target].map(short).join(',')}`);
  }
  if (state.file !== null) query.push(`f=${escapePath(state.file)}`);
  if (state.file !== null && nth > 0) query.push(`n=${nth}`);
  return `#${path.join('/')}${query.length > 0 ? `?${query.join('&')}` : ''}`;
}

/** A readable repo is enough to open a city: any other part that does not parse is dropped and reported. */
export function decodeShare(hash: string): DecodedLink {
  const text = hash.replace(/^#/, '');
  if (text === '') return { ok: false, reason: 'none' };
  const split = text.indexOf('?');
  const [version, owner = '', name = '', sha, ...rest] = (split < 0 ? text : text.slice(0, split)).split('/');
  if (version !== VERSION) return { ok: false, reason: /^\d+$/.test(version ?? '') ? 'version' : 'malformed' };
  if (!isRepo(owner, name) || rest.length > 0) return { ok: false, reason: 'malformed' };

  let damaged = false;
  const read = <T>(value: string | undefined, parse: (raw: string) => T | null): T | null => {
    if (value === undefined || value === '') return null;
    const parsed = parse(value);
    if (parsed === null) damaged = true;
    return parsed;
  };
  const query = new Map<string, string>();
  for (const pair of split < 0 ? [] : text.slice(split + 1).split('&')) {
    const at = pair.indexOf('=');
    if (at > 0) query.set(pair.slice(0, at), pair.slice(at + 1));
  }
  const state: ShareState = {
    owner,
    name,
    sha: read(sha, base64UrlToHex),
    engine: read(query.get('e'), (raw) => (/^[\w.-]{1,40}$/.test(raw) ? raw : null)),
    snapshot: read(query.get('t'), (raw) => bounded(raw, 0)),
    date: read(query.get('d'), parseDay),
    camera: read(query.get('c'), parseCamera),
    file: read(query.get('f'), unescapePath),
    nth: read(query.get('n'), (raw) => (/^\d{1,3}$/.test(raw) ? Number(raw) : null)) ?? 0,
  };
  return { ok: true, state, damaged };
}

/** Six significant digits: finer than a pixel at any distance, and stable when encoded again. */
const short = (n: number): string => String(Number(n.toPrecision(6)));

function bounded(raw: string, min = -LIMIT): number | null {
  if (!/^-?\d+(\.\d+)?(e-?\d+)?$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min && n <= LIMIT ? n : null;
}

function parseDay(raw: string): number | null {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(raw);
  if (!match) return null;
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  // Date.parse rolls 31 February over in some engines; a changed date is a damaged one.
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== iso) return null;
  return ms / 1000;
}

function parseCamera(raw: string): CameraState | null {
  const [mode, ...parts] = raw.split(',');
  const numbers = parts.map((part) => bounded(part));
  if ((mode !== 'o' && mode !== 'w') || numbers.length !== 6 || numbers.includes(null)) return null;
  const [px, py, pz, tx, ty, tz] = numbers as [number, number, number, number, number, number];
  return { mode: mode === 'o' ? 'orbit' : 'walk', position: [px, py, pz], target: [tx, ty, tz] };
}

/** Slashes stay readable. Brackets and quotes are escaped so links survive chat and Markdown. */
const escapePath = (path: string): string =>
  encodeURIComponent(path)
    .replaceAll('%2F', '/')
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function unescapePath(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function hexToBase64Url(hex: string): string {
  const bytes = hex.match(/../g) ?? [];
  return btoa(String.fromCharCode(...bytes.map((b) => Number.parseInt(b, 16))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

function base64UrlToHex(raw: string): string | null {
  if (!/^[A-Za-z0-9_-]{27}$/.test(raw)) return null;
  const binary = atob(raw.replaceAll('-', '+').replaceAll('_', '/'));
  return Array.from(binary, (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}
