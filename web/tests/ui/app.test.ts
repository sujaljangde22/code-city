// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/app/app';
import { encodeShare } from '../../src/app/share';
import { ApiError, type Api } from '../../src/net/api';
import type { CitySummary, Job } from '../../src/net/types';
import type { City } from '../../src/types';
import { StubCityView } from './StubCityView';
import { day, TEST_SHA, testCity } from './city';

const flask: CitySummary = {
  owner: 'pallets', name: 'flask', sha: TEST_SHA, url: '/cities/pallets__flask.bin', bytes: 1, files: 2, commits: 9,
  firstCommit: 0, lastCommit: 1, analysedAt: 1,
};
const full = testCity({
  times: [day('2020-01-01'), day('2021-01-01'), day('2022-01-01')],
  files: [{ path: 'src/a.py' }, { path: 'src/b.py' }],
});
const partial: City = { ...full, partial: true };
const queued: Job = { id: 'j1', repo: { owner: 'new', name: 'repo' }, state: 'queued', stage: 'queued', progress: 0, attempt: 1, error: null, city: null };

class Source extends EventTarget {
  static last: Source;
  static ids = 0;
  readyState = 1;
  constructor() {
    super();
    Source.last = this;
  }
  close(): void {
    this.readyState = 2;
  }
  send(type: string, data: unknown): void {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data), lastEventId: String(++Source.ids) }));
  }
}

/** Lets promise chains and zero timers run. */
const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 20));

async function start(options: { hash?: string; online?: boolean; walk?: boolean; api?: Partial<Api>; shipped?: CitySummary[] } = {}) {
  window.history.replaceState(null, '', `/${options.hash ?? ''}`);
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ cities: options.shipped ?? [flask] }))));
  const view = new StubCityView();
  const api: Api = {
    createJob: () => Promise.resolve(queued),
    job: () => Promise.resolve(queued),
    cities: () => (options.online === false ? Promise.reject(new ApiError('network', 'x')) : Promise.resolve([])),
    city: () => Promise.resolve(null),
    binary: (url) => (url.startsWith('/api/cities/') ? Promise.reject(new ApiError('not_found', 'x', 404)) : Promise.resolve(new TextEncoder().encode(url).buffer)),
    cityUrl: (repo, sha) => `/api/cities/${repo.owner}/${repo.name}/${sha}.bin`,
    eventsUrl: (id) => `/api/jobs/${id}/events`,
    ...options.api,
  };
  const app = new App({
    api,
    view: Promise.resolve(view),
    decodeCity: (buffer) => (new TextDecoder().decode(buffer).includes('chunks') ? partial : full),
    decodeDistrict: (buffer) => ({ district: Number(new TextDecoder().decode(buffer).slice(-1)) - 1, firstFile: 0, time: full.time }),
    base: '/',
    reducedMotion: () => true,
    canWalk: () => options.walk ?? true,
    stream: { createSource: () => new Source() as unknown as EventSource },
  });
  await app.start();
  await settle();
  return { app, view };
}

// happy-dom fires hashchange on pushState and replaceState too. Browsers do not.
window.addEventListener('hashchange', (event) => event.stopImmediatePropagation());

beforeEach(() => {
  window.sessionStorage.clear();
  Source.ids = 0;
});

describe('App', () => {
  it('shows a stored city behind the start page and walks into it without loading it twice', async () => {
    const { app, view } = await start();
    expect(app.screen.value.kind).toBe('landing');
    expect(app.model.value?.repo).toBe('pallets/flask');
    app.openCity(flask);
    await settle();
    expect(app.screen.value.kind).toBe('exploring');
    expect(view.calls.filter((call) => call.startsWith('setCity'))).toHaveLength(1);
    expect(app.clock.time.value).toBe(2);
  });

  it('restores date, camera and file from a link', async () => {
    const camera = { mode: 'orbit', position: [1, 2, 3], target: [4, 5, 6] } as const;
    const hash = encodeShare({ owner: 'pallets', name: 'flask', sha: TEST_SHA, snapshot: 1, date: day('2021-01-01'), camera: { ...camera, position: [1, 2, 3], target: [4, 5, 6] }, file: 'src/b.py' });
    const { app, view } = await start({ hash });
    expect(app.screen.value.kind).toBe('exploring');
    expect([view.time, view.selected, view.camera]).toEqual([1, 1, camera]);
    expect(new URL(app.link()).hash).toBe(hash);
  });

  it('uses the date when the repo was analysed again since, and says so', async () => {
    const hash = encodeShare({ owner: 'pallets', name: 'flask', sha: 'cd'.repeat(20), snapshot: 0, date: day('2021-06-01'), camera: null, file: 'gone.py' });
    const { app, view } = await start({ hash });
    expect(view.time).toBe(1);
    expect(app.toast.value?.text).toMatch(/commit cdcdcdc.*gone\.py is not in this city/);
  });

  it('does not put a phone on foot', async () => {
    const hash = encodeShare({ owner: 'pallets', name: 'flask', sha: TEST_SHA, snapshot: 1, date: null, camera: { mode: 'walk', position: [1, 1.7, 1], target: [0, 0, 0] }, file: null });
    expect((await start({ hash, walk: false })).app.mode.value).toBe('orbit');
    expect((await start({ hash })).app.mode.value).toBe('walk');
  });

  it('offers to analyse a linked repo that is not stored', async () => {
    const { app } = await start({ hash: '#1/new/repo?d=20210601' });
    expect(app.screen.value.kind).toBe('landing');
    expect(app.landingNote.value).toEqual({ kind: 'offer', repo: { owner: 'new', name: 'repo' } });
  });

  it('raises districts as they arrive, then swaps the finished city in and opens the link that asked for it', async () => {
    const { app, view } = await start({ hash: '#1/new/repo?d=20210601' });
    await app.submit('new/repo');
    view.calls.length = 0;
    Source.last.send('progress', { stage: 'sizes', progress: 0.3, message: '' });
    Source.last.send('chunk', { seq: 0, kind: 'skeleton', url: '/api/jobs/j1/chunks/0' });
    Source.last.send('chunk', { seq: 1, kind: 'district', district: 0, url: '/api/jobs/j1/chunks/1' });
    await settle();
    expect(app.screen.value).toMatchObject({ kind: 'building', stage: 'sizes', progress: 0.3, districts: 1, raised: 1 });
    Source.last.send('done', { city: { ...flask, owner: 'new', name: 'repo', url: '/cities/new__repo.bin' } });
    await settle();
    expect(view.calls).toEqual(['setCity partial', 'addDistrict 0', 'setCity full keepCamera']);
    expect(app.screen.value.kind).toBe('exploring');
    expect(view.time).toBe(1);
  });

  it('drops the partial city and late chunks when an attempt is void', async () => {
    let release: (buffer: ArrayBuffer) => void = () => undefined;
    const { app, view } = await start({ shipped: [], api: { binary: () => new Promise((done) => (release = done)) } });
    await app.submit('new/repo');
    Source.last.send('chunk', { seq: 0, kind: 'skeleton', url: '/api/jobs/j1/chunks/0' });
    Source.last.send('retry', { attempt: 2 });
    release(new TextEncoder().encode('chunks/0').buffer);
    await settle();
    expect(view.calls.at(-1)).toBe('clear');
    expect(app.screen.value).toMatchObject({ kind: 'building', attempt: 2, districts: 0 });
  });

  it('turns a failed job into a failure that can be retried', async () => {
    const { app } = await start();
    await app.submit('new/repo');
    Source.last.send('failed', { code: 'timeout', message: 'x' });
    expect(app.screen.value).toMatchObject({ kind: 'failed', failure: { code: 'timeout', repo: queued.repo } });
    app.retry();
    await settle();
    expect(app.screen.value.kind).toBe('building');
  });

  it('keeps the wait of a rate limit', async () => {
    const { app } = await start({ api: { createJob: () => Promise.reject(new ApiError('rate_limited', 'x', 429, 60)) } });
    await app.submit('new/repo');
    const screen = app.screen.value;
    expect(screen.kind === 'failed' && screen.failure.retryAt! - Date.now()).toBeGreaterThan(55_000);
  });

  it('explains itself without a server, and still opens what is stored', async () => {
    const { app } = await start({ online: false });
    await app.submit('new/repo');
    expect(app.screen.value.kind).toBe('landing');
    expect(app.inputError.value).toMatch(/cannot be analysed right now/);
    await app.submit('https://github.com/Pallets/Flask');
    await settle();
    expect(app.screen.value.kind).toBe('exploring');
  });

  it('picks a running analysis up again after a reload', async () => {
    window.sessionStorage.setItem('codecity.job', 'j1');
    const { app } = await start({ hash: '#1/new/repo' });
    expect(app.screen.value).toMatchObject({ kind: 'building', jobId: 'j1' });
  });

  it('reports a file it cannot read instead of an empty city', async () => {
    const { app } = await start({ hash: '#1/pallets/flask', api: { binary: () => Promise.reject(new ApiError('bad_response', 'Status 500', 500)) } });
    expect(app.screen.value).toMatchObject({ kind: 'failed', failure: { code: 'bad_file' } });
  });

  it('comes up from the street to show a file', async () => {
    const { app } = await start();
    app.openCity(flask);
    app.setMode('walk');
    app.select(1, { focus: true });
    expect(app.mode.value).toBe('orbit');
    expect(app.selected.value).toBe(1);
  });
});
