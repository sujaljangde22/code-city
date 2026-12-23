# Code City: plan

Build "code city": paste any public GitHub repo and explore its full history
as a living 3D city. This is a flagship portfolio project. Aim for strong
production-quality engineering and don't simplify because I'm a student.
Save this as PLAN.md, write ARCHITECTURE.md with key trade-offs, then start.
After each phase: test, commit, report real measurements, continue. Stop
only if blocked, or before deploying or spending money.

## Stack
Python + FastAPI, a separate worker, Postgres, TypeScript + Vite + Three.js
with custom GLSL, Docker Compose.

## Phase 1: Analysis engine
- Bare-clone the repo; up to 120 snapshots along first-parent history.
- Read blobs with git cat-file --batch. Cache parsing by blob SHA so an
  unchanged file is parsed only once.
- Track renames so a file keeps its identity.
- Tree-sitter for Python, JS and TS: imports, functions, complexity.
- Per file: size, churn, authors (never emails), bug-fix commits.
- Co-change coupling: file pairs that often change together, ignoring huge
  commits. Flag pairs with no import between them.
- Compact binary output with a versioned schema.

## Phase 2: Renderer
- Stable treemap from each file's largest size ever, so nothing moves.
- One InstancedMesh; snapshot sizes in a data texture, interpolated in the
  vertex shader. No per-building CPU work per frame.
- Walk and orbit modes, GPU picking, time slider with playback.
- Roads = imports, tunnels = hidden coupling, shown for the selected file.
- Benchmark 1k, 5k and 10k buildings.

## Phase 3: Live pipeline
- Postgres job queue using FOR UPDATE SKIP LOCKED, with retries and
  timeouts. Cache by repo + HEAD SHA.
- Stream progress with SSE so districts appear as they finish.
- Security: GitHub URLs only, no shell=True, never execute repo code,
  non-root container, limits on size, time and memory, rate limiting.

## Phase 4: Bug prediction
- Predict which files get a bug-fix commit in the next 6 months.
- Split strictly by time, with no future data in any feature.
- Compare logistic regression and gradient boosting with two simple
  baselines: largest files and most-changed files. Report precision@20 on
  repos not used for training. If the model loses, say so and ship the
  baseline.
- Predicted files smoke; files with many past fixes burn.

## Phase 5: Polish
- Night city, bloom, fog, lit windows, GPU fire and smoke, district labels,
  cinematic flyover, shareable links that save repo, date and camera.
- Preload 5 famous repos plus sujaljangde22/one-more-loop.
- Original art only: no Minecraft assets or names.

## Phase 6: Ship
- Unit and end-to-end tests, GitHub Actions CI, deploy config, and a README
  with an architecture diagram, benchmarks, model results and limitations.

## Rules
- Never fake data, benchmarks or accuracy.
- Keep main working after every phase.
- If time runs short, finish the current phase properly, not three halfway.
