import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApi } from '../../src/net/api';
import { findCity, listCities, loadCatalog } from '../../src/net/catalog';
import { backoff, followJob, type JobStreamHandlers } from '../../src/net/jobStream';
import { parseRepo } from '../../src/net/repoUrl';
import type { CitySummary, Job } from '../../src/net/types';

describe('parseRepo', () => {
  it.each([
    'https://github.com/pallets/flask',
    ' https://github.com/pallets/flask/ ',
    'http://github.com/pallets/flask',
    'https://www.github.com/pallets/flask.git',
    'github.com/pallets/flask',
    'GitHub.com/pallets/flask',
    'pallets/flask',
    'pallets/flask/',
    'pallets/flask.git',
    'https://github.com/pallets/flask/tree/main/src/flask',
    'https://github.com/pallets/flask/blob/main/README.md?plain=1#L10',
    'https://github.com/pallets/flask?tab=readme-ov-file',
    'git@github.com:pallets/flask.git',
    'ssh://git@github.com/pallets/flask.git',
  ])('accepts %s', (text) => {
    expect(parseRepo(text)).toEqual({ ok: true, repo: { owner: 'pallets', name: 'flask' } });
  });

  it.each([
    ['', /Enter a GitHub repo/],
    ['pallets flask', /no spaces/],
    ['pallets', /only the owner/],
    ['https://github.com/pallets', /only the owner/],
    ['https://github.com', /Add the owner/],
    ['https://gitlab.com/a/b', /gitlab\.com/],
    ['gitlab.com/a/b', /gitlab\.com/],
    ['git@bitbucket.org:a/b.git', /bitbucket\.org/],
    ['https://gist.github.com/someone/123', /gist/],
    ['https://github.com.evil.example/a/b', /github\.com\.evil\.example/],
    ['file:///etc/passwd', /Only https/],
    ['http://localhost:8000/a/b', /Only https/],
    ['https://user:secret@github.com/a/b', /Only https/],
    ['../..', /not a name|only the owner|Add the owner/],
    ['-a/b', /not a name/],
    ['a/b$(rm)', /not a name/],
    [`${'a'.repeat(40)}/b`, /not a name/],
  ])('explains what is wrong with %j', (text, message) => {
    const result = parseRepo(text);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(message);
  });

  it('keeps names with dots, dashes and underscores', () => {
    expect(parseRepo('vercel/next.js')).toMatchObject({ repo: { name: 'next.js' } });
    expect(parseRepo('some_company/.github')).toMatchObject({ repo: { owner: 'some_company', name: '.github' } });
  });
});

const summary = (owner: string, name: string, sha: string, lastCommit: number): CitySummary => ({
  owner, name, sha, engine: '1', lastCommit, url: `/cities/${owner}__${name}.bin`, bytes: 1, files: 1, commits: 1, firstCommit: 0, analysedAt: 1,
});
const respond = (body: unknown, init?: ResponseInit): Response => new Response(JSON.stringify(body), init);

describe('api', () => {
  it('turns error bodies and Retry-After into ApiError', async () => {
    const api = createApi(() =>
      Promise.resolve(respond({ error: { code: 'rate_limited', message: 'Slow down' } }, { status: 429, headers: { 'Retry-After': '30' } })),
    );
    await expect(api.createJob({ owner: 'a', name: 'b' })).rejects.toMatchObject({ code: 'rate_limited', message: 'Slow down', retryAfter: 30, status: 429 });
  });

  it('tells an unreachable server from a page that is not the API', async () => {
    await expect(createApi(() => Promise.reject(new TypeError('x'))).cities()).rejects.toMatchObject({ code: 'network' });
    await expect(createApi(() => Promise.resolve(new Response('<!doctype html>'))).cities()).rejects.toMatchObject({ code: 'bad_response' });
    await expect(createApi(() => Promise.resolve(new Response('Bad gateway', { status: 502 }))).cities()).rejects.toMatchObject({ code: 'server_error' });
  });

  it('sends the canonical address and treats an unknown city as null', async () => {
    const calls: [string, RequestInit][] = [];
    const api = createApi((url, init) => {
      calls.push([url as string, init!]);
      return Promise.resolve(respond({ job: { id: '1' } }, { status: calls.length === 1 ? 202 : 404 }));
    });
    await api.createJob({ owner: 'a', name: 'b' });
    expect(JSON.parse(calls[0][1].body as string)).toEqual({ url: 'https://github.com/a/b' });
    expect(await api.city({ owner: 'a', name: 'b' })).toBeNull();
  });

  it('unpacks city files that are stored compressed, and leaves others as they are', async () => {
    const city = new TextEncoder().encode('CCTY and the rest');
    const get = (file: Uint8Array<ArrayBuffer>) => createApi(() => Promise.resolve(new Response(file))).binary('/cities/a__b.bin');
    const packed = new Uint8Array(gzipSync(city));
    expect(new Uint8Array(await get(packed))).toEqual(city);
    expect(new Uint8Array(await get(city))).toEqual(city);
    await expect(get(packed.slice(0, 12))).rejects.toMatchObject({ code: 'bad_response' });
  });
});

describe('catalog', () => {
  const shipped = summary('a', 'one', 'old', 1);
  const files = (index: Response | null) => (): Promise<Response> => (index ? Promise.resolve(index.clone()) : Promise.reject(new TypeError('x')));

  it('works from shipped files alone', async () => {
    const api = createApi(() => Promise.resolve(new Response('<!doctype html>')));
    const catalog = await loadCatalog(api, '/base/', true, files(respond({ cities: [shipped] })));
    expect(catalog).toMatchObject({ online: false, preloaded: 1 });
    expect(catalog.cities[0].url).toBe('/base/cities/a__one.bin');
  });

  it('asks no server where the site has none', async () => {
    const asked: string[] = [];
    const api = createApi((url) => (asked.push(url as string), Promise.resolve(respond({ cities: [] }))));
    expect(await loadCatalog(api, '/', false, files(respond({ cities: [shipped] })))).toMatchObject({ online: false, preloaded: 1 });
    expect(asked).toEqual([]);
  });

  it('is empty, not broken, when a host answers with HTML or nothing', async () => {
    const api = createApi(() => Promise.reject(new TypeError('x')));
    expect(await loadCatalog(api, '/', true, files(new Response('<!doctype html>')))).toEqual({ cities: [], preloaded: 0, online: false });
    expect((await loadCatalog(api, '/', true, files(null))).cities).toEqual([]);
  });

  it('adds analysed cities, lists each repo once at its newest commit, and still finds the exact commit', async () => {
    const newer = summary('A', 'One', 'new', 2);
    const second = summary('c', 'three', 'y', 5);
    const older = summary('c', 'three', 'z', 4);
    const other = summary('b', 'two', 'x', 9);
    const api = createApi(() => Promise.resolve(respond({ cities: [other, newer, older, shipped] })));
    const catalog = await loadCatalog(api, '/', true, files(respond({ cities: [shipped, second] })));
    expect(catalog.online).toBe(true);
    // Shipped cities keep their order and their place, whichever copy is newer.
    expect(listCities(catalog).map((c) => c.sha)).toEqual(['new', 'y', 'x']);
    expect(findCity(catalog, { owner: 'a', name: 'one' })?.sha).toBe('new');
    expect(findCity(catalog, { owner: 'a', name: 'one' }, 'old')?.sha).toBe('old');
    expect(findCity(catalog, { owner: 'a', name: 'nope' })).toBeNull();
  });
});

/** An EventSource the test drives by hand. */
class FakeSource extends EventTarget {
  static all: FakeSource[] = [];
  readyState = 0;
  constructor(readonly url: string) {
    super();
    FakeSource.all.push(this);
  }
  close(): void {
    this.readyState = 2;
  }
  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  send(id: number, type: string, data: unknown): void {
    this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data), lastEventId: String(id) }));
  }
  /** `final` is what the browser does after an HTTP error: it stops retrying. */
  fail(final: boolean): void {
    this.readyState = final ? 2 : 0;
    this.dispatchEvent(new Event('error'));
  }
}

describe('followJob', () => {
  const job: Job = { id: 'j1', repo: { owner: 'a', name: 'b' }, state: 'queued', stage: 'queued', progress: 0, attempt: 1, error: null, city: null };
  const city = summary('a', 'b', 'sha', 1);
  let log: string[];
  let current: Job | ApiError;
  const handlers: JobStreamHandlers = {
    progress: (e) => log.push(`progress ${e.stage} ${e.progress}`),
    chunk: (e) => log.push(`chunk ${e.seq}`),
    retry: (attempt) => log.push(`retry ${attempt}`),
    done: (c) => log.push(`done ${c.sha}`),
    failed: (f) => log.push(`failed ${f.code}`),
    connection: (state) => log.push(state),
  };
  const api = {
    ...createApi(),
    job: () => (current instanceof ApiError ? Promise.reject(current) : Promise.resolve(current)),
  };
  const follow = (start = job): (() => void) =>
    followJob(api, start, handlers, { createSource: (url) => new FakeSource(url) as unknown as EventSource, random: () => 1 });
  const latest = (): FakeSource => FakeSource.all.at(-1)!;

  beforeEach(() => {
    vi.useFakeTimers();
    log = [];
    current = { ...job, state: 'running', stage: 'parse', progress: 0.5 };
    FakeSource.all = [];
  });
  afterEach(() => vi.useRealTimers());

  it('passes events on and closes at the terminal one', () => {
    follow();
    latest().open();
    latest().send(1, 'progress', { stage: 'clone', progress: 0.1, message: '' });
    latest().send(2, 'chunk', { seq: 0, kind: 'skeleton', url: '/x' });
    latest().send(3, 'retry', { attempt: 2 });
    latest().send(4, 'done', { city });
    latest().send(5, 'progress', { stage: 'late', progress: 1, message: '' });
    expect(log).toEqual(['live', 'progress clone 0.1', 'chunk 0', 'retry 2', 'done sha']);
    expect(latest().readyState).toBe(2);
  });

  it('opens a new stream when the browser gives up, and skips what a replay repeats', async () => {
    follow();
    latest().open();
    latest().send(1, 'chunk', { seq: 0 });
    latest().send(2, 'chunk', { seq: 1 });
    latest().fail(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeSource.all).toHaveLength(2);
    latest().open();
    latest().send(1, 'chunk', { seq: 0 });
    latest().send(2, 'chunk', { seq: 1 });
    latest().send(3, 'chunk', { seq: 2 });
    expect(log).toEqual(['live', 'chunk 0', 'chunk 1', 'reconnecting', 'live', 'chunk 2']);
  });

  it('leaves a dropped connection to the browser, which resumes by itself', async () => {
    follow();
    latest().open();
    latest().fail(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(FakeSource.all).toHaveLength(1);
  });

  it('polls when no stream ever opens, noticing retries and the end', async () => {
    follow();
    for (let i = 0; i < 3; i++) {
      latest().fail(true);
      await vi.advanceTimersByTimeAsync(4000);
    }
    expect(FakeSource.all).toHaveLength(3);
    expect(log).toContain('polling');
    expect(log).toContain('progress parse 0.5');
    current = { ...job, state: 'running', attempt: 2 };
    await vi.advanceTimersByTimeAsync(2000);
    expect(log).toContain('retry 2');
    current = { ...job, state: 'succeeded', city };
    await vi.advanceTimersByTimeAsync(2000);
    expect(log.at(-1)).toBe('done sha');
  });

  it('reports a job the server no longer knows, and a server that stays away', async () => {
    const poll = async (): Promise<void> => {
      for (let i = 0; i < 3; i++) {
        latest().fail(true);
        await vi.advanceTimersByTimeAsync(4000);
      }
    };
    current = new ApiError('not_found', 'x', 404);
    follow();
    await poll();
    expect(log.at(-1)).toBe('failed job_lost');
    current = new ApiError('network', 'x');
    follow();
    await poll();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(log.at(-1)).toBe('failed network');
  });

  it('asks about the job when an open stream goes quiet', async () => {
    follow();
    latest().open();
    current = { ...job, state: 'failed', error: { code: 'timeout', message: 'x' } };
    await vi.advanceTimersByTimeAsync(46_000);
    expect(log.at(-1)).toBe('failed timeout');
  });

  it('needs no stream for a finished job, and none after it is stopped', async () => {
    follow({ ...job, state: 'succeeded', city });
    expect(FakeSource.all).toHaveLength(0);
    const stop = follow();
    stop();
    latest().fail(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSource.all).toHaveLength(1);
    expect(log).toEqual(['done sha']);
  });

  it('waits longer after every failure, up to a limit', () => {
    expect([1, 2, 3, 20].map((n) => backoff(n, () => 1))).toEqual([1000, 2000, 4000, 15_000]);
    expect(backoff(1, () => 0)).toBe(500);
  });
});
