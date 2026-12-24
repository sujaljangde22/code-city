import { ApiError, type Api } from './api';
import type { ChunkEvent, CitySummary, Job, JobFailure, ProgressEvent } from './types';

export type Connection = 'live' | 'reconnecting' | 'polling';

export interface JobStreamHandlers {
  progress(event: ProgressEvent): void;
  chunk(event: ChunkEvent): void;
  /** Everything received so far belongs to a failed attempt. */
  retry(attempt: number): void;
  done(city: CitySummary): void;
  failed(failure: JobFailure): void;
  connection(state: Connection): void;
}

export interface JobStreamOptions {
  createSource?: (url: string) => EventSource;
  random?: () => number;
}

/** Consecutive failures before polling: few if streaming never worked here, more if it did. */
const PATIENCE = { neverOpened: 3, openedBefore: 6 };
/** EventSource.CLOSED: the browser will not reconnect by itself. */
const CLOSED = 2;
const POLL_MS = 2_000;
const MAX_DELAY_MS = 15_000;
const SILENCE_MS = 45_000;
const GIVE_UP_MS = 120_000;

/** Exponential backoff with jitter, so many clients do not return in step. */
export const backoff = (failures: number, random = Math.random): number =>
  Math.min(MAX_DELAY_MS, 500 * 2 ** failures) * (0.5 + random() / 2);

/**
 * Follows one job to its end. EventSource resumes by itself with Last-Event-ID after a dropped
 * connection; when it gives up we open a new one, which replays from the start, and skip ids already
 * seen. If no connection ever opens, the job is polled instead.
 */
export function followJob(api: Api, job: Job, handlers: JobStreamHandlers, options: JobStreamOptions = {}): () => void {
  const createSource = options.createSource ?? ((url: string) => new EventSource(url));
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let opened = false;
  let failures = 0;
  let lastId = -1;
  let attempt = job.attempt;
  let unreachableSince: number | null = null;

  function close(): void {
    closed = true;
    source?.close();
    clearTimeout(timer);
    clearTimeout(silence);
  }

  function finish(report: () => void): void {
    if (closed) return;
    close();
    report();
  }

  function settle(current: Job): boolean {
    if (current.state === 'succeeded' && current.city) {
      const { city } = current;
      finish(() => handlers.done(city));
      return true;
    }
    if (current.state === 'failed') {
      finish(() => handlers.failed(current.error ?? { code: 'internal', message: 'The analysis failed.' }));
      return true;
    }
    return false;
  }

  /** A half-open connection stays silent for ever, so silence is checked against the job itself. */
  function watchSilence(): void {
    clearTimeout(silence);
    silence = setTimeout(() => {
      api.job(job.id).then(
        (current) => closed || settle(current) || watchSilence(),
        () => closed || watchSilence(),
      );
    }, SILENCE_MS);
  }

  function connect(): void {
    const current = createSource(api.eventsUrl(job.id));
    source = current;
    const listen = <T>(type: string, handle: (data: T) => void): void => {
      current.addEventListener(type, (event) => {
        const { data, lastEventId } = event as MessageEvent<string>;
        const id = Number.parseInt(lastEventId, 10);
        if (closed || (Number.isFinite(id) && id <= lastId)) return;
        if (Number.isFinite(id)) lastId = id;
        watchSilence();
        handle(JSON.parse(data) as T);
      });
    };
    current.addEventListener('open', () => {
      opened = true;
      failures = 0;
      handlers.connection('live');
      watchSilence();
    });
    current.addEventListener('error', () => {
      if (closed) return;
      failures++;
      if (failures >= (opened ? PATIENCE.openedBefore : PATIENCE.neverOpened)) {
        current.close();
        handlers.connection('polling');
        void poll();
        return;
      }
      handlers.connection('reconnecting');
      if (current.readyState === CLOSED) timer = setTimeout(connect, backoff(failures, options.random));
    });
    listen<ProgressEvent>('progress', handlers.progress);
    listen<ChunkEvent>('chunk', handlers.chunk);
    listen<{ attempt: number }>('retry', (event) => {
      attempt = event.attempt;
      handlers.retry(event.attempt);
    });
    listen<{ city: CitySummary }>('done', ({ city }) => finish(() => handlers.done(city)));
    listen<JobFailure>('failed', (failure) => finish(() => handlers.failed(failure)));
  }

  async function poll(): Promise<void> {
    let delay = POLL_MS;
    try {
      const current = await api.job(job.id);
      if (closed || settle(current)) return;
      if (unreachableSince !== null) handlers.connection('polling');
      unreachableSince = null;
      failures = 0;
      if (current.attempt > attempt) {
        attempt = current.attempt;
        handlers.retry(attempt);
      }
      handlers.progress({ stage: current.stage, progress: current.progress, message: '' });
    } catch (error) {
      if (closed) return;
      if (error instanceof ApiError && error.status === 404) {
        finish(() => handlers.failed({ code: 'job_lost', message: 'The server no longer knows this analysis.' }));
        return;
      }
      unreachableSince ??= Date.now();
      if (Date.now() - unreachableSince > GIVE_UP_MS) {
        finish(() => handlers.failed({ code: 'network', message: 'The server could not be reached.' }));
        return;
      }
      handlers.connection('reconnecting');
      delay = backoff(++failures, options.random);
    }
    timer = setTimeout(() => void poll(), delay);
  }

  if (!settle(job)) connect();
  return close;
}
