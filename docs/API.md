# HTTP API contract

All JSON. Errors are `{"error": {"code": "snake_case", "message": "for humans"}}`.

Any route may also answer `400 bad_request`, `404 not_found`, `405 method_not_allowed`,
`413 body_too_large`, `500 internal`, or `503 unavailable` + `Retry-After` when the database is down.

A city's bytes depend on the commit **and** the engine version (`codecity.__version__`). Raise the version
whenever the engine or the shipped predictor changes its output, or cached cities stay as they were.

| method, path | result |
|---|---|
| `POST /api/jobs` `{"url": "https://github.com/o/r"}` | `202 {"job": Job}`. Also accepts `o/r`. Joins the active job for the same repo if there is one. `400 invalid_url`, `429 rate_limited` + `Retry-After` |
| `GET /api/jobs/{id}` | `200 {"job": Job}` |
| `GET /api/jobs/{id}/events` | SSE, resumable with `Last-Event-ID`. `204` when the job has ended and every event was already received, which stops an `EventSource`. `429` when a client holds too many streams |
| `GET /api/jobs/{id}/chunks/{seq}` | CCTY chunk, `application/octet-stream`, `Content-Encoding: gzip` |
| `GET /api/cities` | `200 {"cities": [CitySummary]}` |
| `GET /api/cities/{owner}/{name}` | latest `CitySummary` |
| `GET /api/cities/{owner}/{name}/{sha}.bin?engine=0.2.0` | full CCTY, gzip, `Cache-Control: public, max-age=31536000, immutable`. Without `engine` the newest build of that commit, cached for 5 minutes. Use `CitySummary.url`, which names the engine |
| `GET /healthz` | `200` when the database answers |

Only `GET` and `POST`: `HEAD` is answered with `405`, and `Range` is ignored. Finished cities can be evicted when
storage runs out (never within 10 minutes of the last submission), so a `.bin` may answer `404` later; submit the repository
again. An hour after a job has ended, its chunks are gone and its event stream holds only the last event.

```ts
type Job = { id: string; repo: {owner: string; name: string};
  state: "queued" | "running" | "succeeded" | "failed";
  stage: string; progress: number /* 0..1 */; attempt: number;
  error: {code: string; message: string} | null;
  city: CitySummary | null };
type CitySummary = { owner: string; name: string; sha: string;
  engine: string /* version that made the city */; url: string /* of the .bin */;
  bytes: number /* raw CCTY, before gzip */; files: number; commits: number; firstCommit: number; lastCommit: number; analysedAt: number };
```

## SSE events
Every event has a monotonically increasing `id` within the job.
- `progress` `{"stage": "queued|clone|history|sizes|parse|coupling|predict|encode", "progress": 0.42, "message": "..."}`
- `chunk` `{"seq": 0, "kind": "skeleton" | "district", "district": 3, "url": "/api/jobs/<id>/chunks/0"}`
- `retry` `{"attempt": 2}`: chunks from the earlier attempt are void; the client clears its partial city.
  `progress` never goes back within a job: during another attempt it stands still until the work has caught up
- `done` `{"city": CitySummary}`: terminal
- `failed` `{"code": "repo_too_large|not_found|timeout|empty_repo|too_many_commits|internal", "message": "..."}`: terminal

A comment line (`: ping`) is sent every 15 s.

## Static mode
Without a backend the web app reads `/cities/index.json` (`{"cities": [CitySummary]}`) and
`/cities/<owner>__<name>.bin` (raw CCTY; gzipped in a `VITE_STATIC` build, which the client recognises by its first bytes). The preloaded cities are served this way in every mode.
Here `CitySummary.url` is `/cities/<owner>__<name>.bin`, and the list is in display order. The files are in the repository;
`python -m codecity.preload` rebuilds them from the bare clones in `.cache/clones`.
