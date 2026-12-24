import { describe, expect, it } from 'vitest';
import { describeFailure } from '../../src/app/failures';
import { formatCount, formatDuration, formatWait, formatYearRange } from '../../src/app/format';
import { advance, startBuilding, type Failure } from '../../src/app/machine';
import { CityModel } from '../../src/app/model';
import { createSearch } from '../../src/app/search';
import { batch, computed, effect, signal } from '../../src/app/signal';
import type { Job } from '../../src/net/types';
import { day, testCity } from './city';

describe('signals', () => {
  it('run effects only for what they read last time', () => {
    const [flag, a, b] = [signal(true), signal(1), signal(2)];
    const seen: number[] = [];
    const stop = effect(() => void seen.push(flag.value ? a.value : b.value));
    b.value = 3;
    flag.value = false;
    a.value = 9;
    b.value = 4;
    stop();
    b.value = 5;
    expect(seen).toEqual([1, 3, 4]);
  });

  it('batch several writes and derive without stale values', () => {
    const [a, b] = [signal(1), signal(1)];
    const sum = computed(() => a.value + b.value);
    const seen: number[] = [];
    effect(() => void seen.push(sum.value));
    batch(() => {
      a.value = 5;
      b.value = 6;
    });
    expect(seen).toEqual([2, 11]);
  });
});

const job: Job = {
  id: 'j', repo: { owner: 'a', name: 'b' }, state: 'queued', stage: 'queued', progress: 0, attempt: 1, error: null, city: null,
};

describe('building', () => {
  it('reports only what the server said', () => {
    let state = startBuilding(job);
    state = advance(state, { type: 'progress', stage: 'sizes', progress: 0.3, message: '40 files' });
    state = advance(state, { type: 'skeleton', districts: 3 });
    state = advance(state, { type: 'district' });
    expect(state).toMatchObject({ stage: 'sizes', progress: 0.3, message: '40 files', districts: 3, raised: 1 });
    state = advance(state, { type: 'progress', stage: 'a stage from the future', progress: 7, message: '' });
    expect(state).toMatchObject({ stage: 'sizes', progress: 1 });
  });

  it('forgets the partial city when an attempt is void, but not how far it got', () => {
    let state = advance(startBuilding(job), { type: 'progress', stage: 'sizes', progress: 0.4, message: '' });
    state = advance(state, { type: 'skeleton', districts: 3 });
    state = advance(advance(state, { type: 'district' }), { type: 'retry', attempt: 2 });
    expect(state).toMatchObject({ attempt: 2, stage: 'queued', progress: 0.4, districts: 0, raised: 0 });
  });
});

describe('failures', () => {
  const failure = (code: string, retryAt: number | null = null): Failure => ({ repo: { owner: 'a', name: 'b' }, code, message: 'It is 2 GB', retryAt });

  it('say whether trying again can help', () => {
    const retry = (code: string): boolean => describeFailure(failure(code), 0).retry;
    expect(['timeout', 'internal', 'network', 'rate_limited', 'job_lost'].every(retry)).toBe(true);
    expect(['not_found', 'repo_too_large', 'too_many_commits', 'empty_repo'].some(retry)).toBe(false);
  });

  it('give the wait and the server’s reason', () => {
    expect(describeFailure(failure('rate_limited', 95_000), 0).body).toContain('2 minutes');
    expect(describeFailure(failure('rate_limited', 95_000), 95_000).body).toContain('now');
    expect(describeFailure(failure('repo_too_large'), 0).body).toMatch(/^It is 2 GB\. /);
  });
});

describe('formatting', () => {
  it('is plain', () => {
    expect(formatCount(9412)).toBe('9,412');
    expect(formatYearRange(day('2010-01-01'), day('2010-12-31'))).toBe('2010');
    expect(formatWait(0.4)).toBe('1 second');
    expect(formatWait(3600)).toBe('60 minutes');
    expect(formatDuration(65_400)).toBe('1 min 5 s');
  });
});

describe('file search', () => {
  const model = new CityModel(
    testCity({
      times: [day('2020-01-01'), day('2021-01-01')],
      files: [
        { path: 'app/routes_test_data/readme.md', sizes: [[0, 900]] },
        { path: 'app/web/routes.py', sizes: [[0, 50]], renames: [[0, 'old/urls.py'], [1, 'app/web/routes.py']] },
        { path: 'app/web/subroutes.py', sizes: [[0, 20]] },
        { path: 'tests/test_routes.py', sizes: [[0, 30], [1, null]] },
      ],
    }),
  );
  const find = createSearch(model);
  const paths = (query: string): string[] => find(query).map((hit) => model.path(hit.file));

  it('puts file names above folders and starts of words above middles', () => {
    expect(paths('routes')).toEqual(['app/web/routes.py', 'tests/test_routes.py', 'app/web/subroutes.py', 'app/routes_test_data/readme.md']);
  });

  it('needs every word, in any order and case', () => {
    expect(paths('PY test')).toEqual(['tests/test_routes.py']);
    expect(paths('zzz')).toEqual([]);
  });

  it('finds renamed files by an old path and says which', () => {
    expect(find('urls')).toEqual([{ file: 1, former: 'old/urls.py' }]);
  });

  it('offers the largest living files before anything is typed', () => {
    expect(paths(' ')).toEqual(['app/routes_test_data/readme.md', 'app/web/routes.py', 'app/web/subroutes.py']);
  });
});
