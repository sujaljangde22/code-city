# HTTP API contract

All JSON. Errors are `{"error": {"code": "snake_case", "message": "for humans"}}`.

| method, path | result |
|---|---|
| `POST /api/jobs` `{"url": "https://github.com/o/r"}` | `202 {"job": Job}`. Also accepts `o/r`. Joins the active job for the same repo if there is one. `400 invalid_url`, `429 rate_limited` + `Retry-After` |
| `GET /api/jobs/{id}` | `200 {"job": Job}` |
| `GET /api/jobs/{id}/events` | SSE, resumable with `Last-Event-ID` |
| `GET /api/jobs/{id}/chunks/{seq}` | CCTY chunk, `application/octet-stream`, `Content-Encoding: gzip` |
| `GET /api/cities` | `200 {"cities": [CitySummary]}` |
| `GET /api/cities/{owner}/{name}` | latest `CitySummary` |
| `GET /api/cities/{owner}/{name}/{sha}.bin` | full CCTY, gzip, `Cache-Control: public, max-age=31536000, immutable` |
| `GET /healthz` | `200` when the database answers |

```ts
type Job = { id: string; repo: {owner: string; name: string};
  state: "queued" | "running" | "succeeded" | "failed";
  stage: string; progress: number /* 0..1 */; attempt: number;
  error: {code: string; message: string} | null;
  city: CitySummary | null };
type CitySummary = { owner: string; name: string; sha: string; url: string /* of the .bin */;
  bytes: number; files: number; commits: number; firstCommit: number; lastCommit: number; analysedAt: number };
```

## SSE events
Every event has a monotonically increasing `id` within the job.
- `progress` `{"stage": "queued|clone|history|sizes|parse|coupling|predict|encode", "progress": 0.42, "message": "..."}`
- `chunk` `{"seq": 0, "kind": "skeleton" | "district", "district": 3, "url": "/api/jobs/<id>/chunks/0"}`
- `retry` `{"attempt": 2}`: chunks from the earlier attempt are void; the client clears its partial city
- `done` `{"city": CitySummary}`: terminal
- `failed` `{"code": "repo_too_large|not_found|timeout|empty_repo|too_many_commits|internal", "message": "..."}`: terminal

A comment line (`: ping`) is sent every 15 s.

## Static mode
Without a backend the web app reads `/cities/index.json` (`{"cities": [CitySummary]}`) and
`/cities/<owner>__<name>.bin` (raw CCTY). The preloaded cities are served this way in every mode.
