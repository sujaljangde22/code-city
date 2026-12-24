/** Wire types of docs/API.md. */

export interface CitySummary {
  owner: string;
  name: string;
  sha: string;
  /** Version of the engine that made it. */
  engine: string;
  url: string;
  bytes: number;
  files: number;
  commits: number;
  firstCommit: number;
  lastCommit: number;
  analysedAt: number;
}

export interface JobFailure { code: string; message: string }

export interface Job {
  id: string;
  repo: { owner: string; name: string };
  state: 'queued' | 'running' | 'succeeded' | 'failed';
  stage: string;
  progress: number;
  attempt: number;
  error: JobFailure | null;
  city: CitySummary | null;
}

export interface ProgressEvent { stage: string; progress: number; message: string }
export interface ChunkEvent { seq: number; kind: 'skeleton' | 'district'; district?: number; url: string }
