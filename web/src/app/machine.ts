import type { Job, JobFailure, ProgressEvent } from '../net/types';
import type { Connection } from '../net/jobStream';
import type { RepoRef } from '../net/repoUrl';

/** Stages in the order the engine runs them; see the `progress` event in docs/API.md. */
export const STAGES = ['queued', 'clone', 'history', 'sizes', 'parse', 'coupling', 'predict', 'encode'] as const;
export type Stage = (typeof STAGES)[number];

/** One stored city: enough to fetch it. Lists also say which engine version made it. */
export interface CityRef extends RepoRef { sha: string; url: string; engine?: string }

export interface Failure extends JobFailure {
  repo: RepoRef;
  /** Unix ms from which another try can succeed. */
  retryAt: number | null;
}

export interface Building {
  kind: 'building';
  repo: RepoRef;
  jobId: string;
  stage: Stage;
  /** 0..1 as reported by the server; never estimated here. */
  progress: number;
  message: string;
  attempt: number;
  connection: Connection;
  /** Districts standing, and how many the skeleton announced (0 before it arrives). */
  raised: number;
  districts: number;
}

export type Screen =
  | { kind: 'landing' }
  | { kind: 'opening'; repo: RepoRef }
  | Building
  | { kind: 'exploring'; repo: CityRef }
  | { kind: 'failed'; failure: Failure };

export type JobEvent =
  | ({ type: 'progress' } & ProgressEvent)
  | { type: 'retry'; attempt: number }
  | { type: 'connection'; connection: Connection }
  | { type: 'skeleton'; districts: number }
  | { type: 'district' };

export const startBuilding = (job: Job): Building => ({
  kind: 'building',
  repo: job.repo,
  jobId: job.id,
  stage: toStage(job.stage, 'queued'),
  progress: job.progress,
  message: '',
  attempt: job.attempt,
  connection: 'live',
  raised: 0,
  districts: 0,
});

export function advance(state: Building, event: JobEvent): Building {
  switch (event.type) {
    case 'progress':
      return { ...state, stage: toStage(event.stage, state.stage), progress: clamp01(event.progress), message: event.message };
    case 'retry': // The next attempt starts over, but the server never reports less progress than before.
      return { ...state, attempt: event.attempt, stage: 'queued', message: '', raised: 0, districts: 0 };
    case 'connection':
      return { ...state, connection: event.connection };
    case 'skeleton':
      return { ...state, districts: event.districts, raised: 0 };
    case 'district':
      return { ...state, raised: state.raised + 1 };
  }
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

/** An unknown stage from a newer server keeps the last known one. */
const toStage = (stage: string, fallback: Stage): Stage => STAGES.find((known) => known === stage) ?? fallback;
