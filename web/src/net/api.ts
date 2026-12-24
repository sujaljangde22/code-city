import type { CitySummary, Job } from './types';
import { repoUrl, type RepoRef } from './repoUrl';

/** A request that did not succeed. `code` is the server's, or one of `network` and `bad_response`. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 0,
    /** Seconds, from the Retry-After header. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface Api {
  createJob(repo: RepoRef): Promise<Job>;
  job(id: string): Promise<Job>;
  cities(): Promise<CitySummary[]>;
  /** Null when the server has no city for this repo. */
  city(repo: RepoRef): Promise<CitySummary | null>;
  binary(url: string): Promise<ArrayBuffer>;
  /** Where the server keeps the city of one exact commit, if it still has it: one build, or the newest without `engine`. */
  cityUrl(repo: RepoRef, sha: string, engine?: string): string;
  eventsUrl(jobId: string): string;
}

const TIMEOUT_MS = 20_000;

export function createApi(fetcher: typeof fetch = (...args) => fetch(...args)): Api {
  async function request(url: string, init: RequestInit = {}, timeout = TIMEOUT_MS): Promise<Response> {
    let response: Response;
    try {
      response = await fetcher(url, { ...init, signal: AbortSignal.timeout(timeout) });
    } catch {
      throw new ApiError('network', 'The server could not be reached.');
    }
    if (!response.ok) throw await toError(response);
    return response;
  }

  async function json<T>(key: string, url: string, init?: RequestInit): Promise<T> {
    const response = await request(url, init);
    const body: unknown = await response.json().catch(() => null);
    if (typeof body !== 'object' || body === null || !(key in body)) {
      throw new ApiError('bad_response', 'The server sent an answer this page does not understand.', response.status);
    }
    return (body as Record<string, T>)[key];
  }

  return {
    createJob: (repo) =>
      json<Job>('job', '/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: repoUrl(repo) }),
      }),
    job: (id) => json<Job>('job', `/api/jobs/${encodeURIComponent(id)}`),
    cities: () => json<CitySummary[]>('cities', '/api/cities'),
    async city(repo) {
      try {
        const response = await request(`/api/cities/${repo.owner}/${repo.name}`);
        return (await response.json()) as CitySummary;
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    binary: async (url) => unpack(await (await request(url, {}, 120_000)).arrayBuffer()),
    cityUrl: (repo, sha, engine) =>
      `/api/cities/${repo.owner}/${repo.name}/${sha}.bin${engine === undefined ? '' : `?engine=${encodeURIComponent(engine)}`}`,
    eventsUrl: (jobId) => `/api/jobs/${encodeURIComponent(jobId)}/events`,
  };
}

/** The build for a static host stores its cities compressed, because many hosts send unknown files as they are. */
async function unpack(file: ArrayBuffer): Promise<ArrayBuffer> {
  const [first, second] = new Uint8Array(file);
  if (first !== 0x1f || second !== 0x8b) return file;
  try {
    return await new Response(new Blob([file]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  } catch {
    throw new ApiError('bad_response', 'The city file is damaged.');
  }
}

async function toError(response: Response): Promise<ApiError> {
  const body: unknown = await response.json().catch(() => null);
  const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
  const wait = Number(response.headers.get('Retry-After'));
  return new ApiError(
    typeof error?.code === 'string' ? error.code : response.status >= 500 ? 'server_error' : 'bad_response',
    typeof error?.message === 'string' ? error.message : `The server answered with status ${response.status}.`,
    response.status,
    Number.isFinite(wait) && wait > 0 ? wait : null,
  );
}
