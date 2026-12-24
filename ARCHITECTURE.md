# Architecture

```
browser ── POST /api/jobs ──▶ FastAPI ──▶ Postgres ◀── worker ──▶ gateway ──▶ github.com
   ▲                            │  jobs, events,          │  git clone --bare
   │◀── SSE + CCTY chunks ──────┘  chunks, cities         └─ sandboxed child: engine, model
   │
   └─ decode ──▶ Web Worker: treemap, state per snapshot ──▶ data texture ──▶ instanced draws, custom GLSL
```

| part | where | contract |
|---|---|---|
| engine | `backend/src/codecity/engine` | git history in, [CCTY](docs/FORMAT.md) out. No network, no database |
| server, worker | `backend/src/codecity/{server,worker}` | [HTTP + SSE](docs/API.md) |
| ml | `backend/src/codecity/ml` | features from a revision, never from later commits |
| web | `web/` | reads CCTY; works with or without a backend |

## Key trade-offs

**First-parent snapshots, full-history statistics.** Snapshots follow the first-parent chain, so
each one is a state the main branch really had. But a merge commit names the person who merged and
hides the message that says "fix". Authors, churn and fixes are therefore counted from every non-merge
commit, each assigned to the mainline commit that brought it in. Cost: paths on side branches need
their own rename resolution.

**Snapshots evenly spaced by commit, not by date.** Playback then shows steady change instead of
freezing through quiet years. Cost: the slider is not linear in time, so it always shows the date.

**The plot is the largest size ever; the height is the size now.** Nothing moves when time does, so
the city can be learned like a real one. Cost: land stays reserved for files that shrank or were deleted.
A renamed file stands at its final address for its whole life.

**Plots from bytes, heights from lines.** `git cat-file --batch-check` gives byte sizes without reading
content, so the whole layout is known within seconds and districts can rise as they are parsed. Lines
would be a purer single metric but need every blob read before the first plot can be placed.

**Layout runs in the client.** The file holds facts, not coordinates, so the layout can be improved
without re-analysing. Cost: it must be deterministic, or shared camera links would break.

**A custom binary format.** Columns are typed arrays the browser can view without parsing, and
only changes are stored, not a files × snapshots matrix. Protobuf or Arrow would bring tooling but also a
runtime dependency and copies. The price is a hand-written reader in two languages, held together by a spec and
cross-language tests.

**Animation lives on the GPU.** Sizes for all snapshots sit in one texture and the vertex shader
interpolates between two of them. Moving through time changes one uniform. Cost: anything the CPU needs
(picking, collision) has to use its own path.

**One mesh for every building.** There are fourteen shapes, from twisted towers to domes, but only one mesh: rings from
the ground to the roof, which the vertex shader bends into a shape. So all buildings are still drawn together, floors can
come and go on any of them, and picking, shadows and reflection cannot disagree with the picture, because they share its
code. The kind and the largest size of a file narrow the choice of its shape and a fixed kind of chance does the rest; a
shape measures nothing. Cost: shapes live in GLSL, where they are harder to test than data would be.

**Instanced draws, without `InstancedMesh`.** Three.js's `InstancedMesh` adds a 4 x 4 matrix per instance that the CPU
would fill in; a building needs only its plot, which never changes, and its row in the state texture. The buffer is sorted
into at most about 80 square blocks. Each pass draws only those it can see, near ones first and far ones with less detail.
Cost: more draw calls than a single one, though their number depends on blocks and not on files.

**Quality follows measured frame times.** Five tiers trade resolution, shadows, reflection, soft shade and bloom for
speed. A tier that proved too slow is not tried again. Without a graphics card the city is drawn only when something
changes, so it is usable but a large one still moves slowly, and the page says so.

**Postgres is the queue, the event log and the artifact store.** One transaction can finish a job
and publish its city, and there is one thing to run and back up. `SKIP LOCKED` is ample for jobs that take
seconds to minutes. Cost: artifacts in `bytea` would not suit gigabytes; at a few hundred KB each they do.

**The worker treats every repository as hostile** ([SECURITY.md](docs/SECURITY.md)). Repository code is never checked out or run; the
clone is bare and tree-sitter only reads. Analysis runs in a child process with its own limits, so
a parser crash fails one job and not the worker.

**Hidden coupling can be "unknown".** With no import between two files, the pair is called hidden only if
both are in a language we parse. Otherwise the missing import means nothing, and we say so.

**The prediction has to beat a sort.** The model is compared with "largest files" and "most-changed files"
on repositories it never saw, later in time than its training data. If it does not win, the baseline ships.
It won by a small margin, which the [model card](docs/MODEL_CARD.md) does not hide. The published numbers are tied to a digest
of the code that computed them, so code that affects them is only changed together with a new evaluation.
