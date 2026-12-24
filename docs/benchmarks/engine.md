# Engine benchmarks

Measured on 24 December 2026 on an Apple M5 (10 cores, 16 GB, macOS 27.2.1, git 2.54.0, Python 3.12.16) with nothing else
of ours running. The load average was 3.0 before and 5.3 after. Runs of the same input differ by up to 12 %.

```sh
cd backend
.venv/bin/python tests/engine/bench.py --runs 3 --workers 3 ../.cache/clones/{sujaljangde22__one-more-loop,pallets__flask,psf__requests,expressjs__express,vuejs__core,django__django}.git
```
Cloning is not included. Every run starts a new process with an empty cache.

## Work
| repository | HEAD | commits | main line | files | snapshots | blobs parsed | file versions | saved |
|---|---|--:|--:|--:|--:|--:|--:|--:|
| sujaljangde22/one-more-loop | `8098cd508945` | 2 | 2 | 10 | 2 | 16 | 17 | 1.1x |
| pallets/flask | `49943b5a9441` | 5,566 | 2,283 | 436 | 120 | 4,041 | 21,859 | 5.4x |
| psf/requests | `76dfda3dbbe3` | 6,497 | 2,671 | 364 | 120 | 2,820 | 12,681 | 4.5x |
| expressjs/express | `43fca52d28a4` | 6,186 | 3,916 | 675 | 120 | 3,585 | 16,995 | 4.7x |
| vuejs/core | `82ff51893530` | 7,377 | 6,656 | 862 | 120 | 10,715 | 55,598 | 5.2x |
| django/django | `bb4be85f88aa` | 35,210 | 34,244 | 7,429 | 120 | 71,533 | 411,265 | 5.7x |

- *Commits* includes merges. *File versions* is what a parser without a cache would read: every file that exists, at every
  snapshot. That is less than files x snapshots, because most files do not exist all the time.
- *Blobs parsed* is distinct content among those. For the five larger repositories it was also counted inside the analyzer, and matched.

## Time, memory and size
Wall and CPU seconds are medians of 3 runs; the stages are from the last run and do not include process start.

| repository | wall s (all runs) | CPU s | history | sizes | parse | coupling | encode | peak MB | raw KB | gzip KB |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| sujaljangde22/one-more-loop | 0.2 (0.20 to 0.21) | 0.1 | 0.04 | 0.02 | 0.01 | 0.00 | 0.00 | 43 | 2 | 1 |
| pallets/flask | 1.2 (1.14 to 1.23) | 3.0 | 0.41 | 0.04 | 0.61 | 0.00 | 0.01 | 300 | 122 | 43 |
| psf/requests | 1.2 (1.20 to 1.22) | 3.0 | 0.36 | 0.04 | 0.69 | 0.00 | 0.01 | 304 | 95 | 34 |
| expressjs/express | 1.0 (0.94 to 1.01) | 2.3 | 0.36 | 0.04 | 0.47 | 0.01 | 0.01 | 300 | 135 | 48 |
| vuejs/core | 4.1 (3.79 to 4.20) | 12.1 | 0.84 | 0.08 | 2.99 | 0.01 | 0.03 | 444 | 303 | 101 |
| django/django | 26.4 (24.43 to 27.36) | 73.6 | 6.39 | 0.44 | 20.04 | 0.04 | 0.20 | 1,271 | 2,119 | 588 |

- *Peak MB* is the sum of resident memory over the main process, three parser processes and git, sampled every 50 ms.
  Memory that the processes share is counted once per process, so the real figure is lower.
- On a busy machine (load 5 to 20) the same django runs took 44 to 79 s.

## Where the time goes
Parsing dominates. django has 42,351 Python blobs with 636 MB of source. On a sample of 1,059 of them (15.8 MB, one
process) tree-sitter took 1.38 s and the queries 0.47 s, of 2.14 s in total. Reading them from git took 0.07 s.

## Checked against git
| repository | trees compared | different | non-merge commits, engine / git | line counts compared with `wc -l` | wrong | churn missing |
|---|--:|--:|--:|--:|--:|--:|
| pallets/flask | 120 | 0 | 3,832 / 3,832 | 230 | 0 | 0.60% |
| psf/requests | 120 | 0 | 4,885 / 4,885 | 122 | 0 | 2.08% |
| expressjs/express | 120 | 0 | 5,701 / 5,701 | 216 | 0 | 0.39% |
| vuejs/core | 120 | 0 | 7,342 / 7,342 | 400 | 0 | 0.26% |
| django/django | 120 | 0 | 34,619 / 34,619 | 400 | 0 | 0.02% |

- *Trees*: path and blob of every regular file at every snapshot, against `git ls-tree -r`.
- *Line counts*: up to 400 random files at HEAD. An unterminated last line counts as a line here, unlike in `wc -l`.
- *Churn missing*: lines in `git log --no-merges --numstat -M` that the engine does not credit to a file. The engine drops
  changes to paths that never reached the main line, symlinks and submodules; the total was not broken down further.

Commits per file, compared with `git log --no-merges`:

| file | engine | `--follow` | path only | why they differ |
|---|--:|--:|--:|---|
| django `django/db/models/query.py` | 650 | 650 | 648 | Path only skips commits that a merge made redundant |
| vue `packages/runtime-core/src/renderer.ts` | 495 | 495 | 320 | Three names over time |
| flask `src/flask/app.py` | 598 | 491 | 139 | Three names. `--full-history` over all three gives 599; the extra commit moved the file to `sansio/app.py`, and the engine credits it there |
| requests `src/requests/models.py` | 735 | 832 | 18 | At the file's creation `--follow` jumps to the similar `core.py`. The engine starts a new file |
| requests `tests/test_requests.py` | 404 | 537 | 246 | Two files in turn: the first was deleted in 2012 (217 commits) and is a separate building. All names together: 621 = 404 + 217 |
| requests `src/requests/sessions.py` | 347 | 347 | 11 | Includes one commit from a branch where it was called `session.py` |

Coupling: for flask's `app.py` and `helpers.py`, the engine and a separate count from `git log --name-only` over all their
names both give 93 shared commits and a strength of 0.12.
