# Code City backend

One Python package with four parts. This file covers the **engine**; the HTTP API is in
[docs/API.md](../docs/API.md) and the overall design in [ARCHITECTURE.md](../ARCHITECTURE.md).

```
src/codecity/engine   git history in, one binary city file out. No network, no database
src/codecity/server   HTTP API and event streams
src/codecity/worker   takes jobs, clones, runs the engine in a sandbox
src/codecity/ml       bug prediction, built on the engine's history reader
```

## Use the engine
```sh
uv sync --all-extras --all-groups
git clone --bare --no-tags https://github.com/pallets/flask flask.git
uv run codecity analyze flask.git --owner pallets --name flask -o flask.bin
uv run codecity inspect flask.bin
```
```python
from codecity.engine.analyze import analyze  # the whole pipeline, with progress events
from codecity.engine.history import read_history  # commits, authors and file identities at any revision
from codecity.engine.facts import file_facts  # size, complexity, imports, coupling per live file
```
Large inputs are parsed in `spawn`ed processes, so a script that calls these needs the usual
`if __name__ == "__main__":` guard. `AnalyzeOptions(parse_workers=1)` stays in one process.

## How it works
| step | module | what happens |
|---|---|---|
| read history | `git.py`, `history.py` | One `git log`, then `git diff-tree --stdin` in parallel. Merges are compared with their first parent |
| follow files | `identity.py` | Path to file id, commit by commit along the main line. Side branches are resolved backwards from their merge |
| name people, spot fixes | `authors.py`, `bugfix.py` | Merge by email, show names only. [How accurate the fix detection is](../docs/BUGFIX_LABELS.md) |
| pick snapshots | `timeline.py` | Up to 120 main-line commits, evenly spaced, always the first and the last |
| lay out | `classify.py`, `districts.py` | Sizes from `cat-file --batch-check`. The skeleton is sent before any file is parsed |
| parse | `blobs.py`, `parse.py` | Each worker owns one `cat-file --batch`. Results are cached by blob, so each is parsed once |
| connect | `imports.py`, `manifests.py`, `coupling.py` | Imports for all snapshots at once, using bit masks. Pairs that change together |
| write | `city.py`, `format.py` | The [CCTY container](../docs/FORMAT.md) |

Definitions live next to the code: what counts as complexity in `parse.py`, which files are excluded in
`classify.py`, which imports are resolved in `imports.py`, coupling strength in `coupling.py`.

## Rules worth knowing
- **A rename keeps the file's identity**, as does deleting a path and adding it again. Git's own similarity test
  (50%) decides what a rename is. A swap of two names in one commit looks like two edits to git, so identities stay
  with the paths.
- **Every non-merge commit counts once**, on the main-line commit that brought it in. A cherry-picked commit exists twice
  in git and counts twice. Changes to paths that never reached the main line are dropped.
- **Nothing after the requested revision is used**: not the mailmap, not gitattributes, not later renames.
- **Repositories are hostile input.** `git.py` is the only place that starts a process. It passes argument lists,
  builds the environment from scratch, and turns off hooks, external diffs, textconv, replace refs and lazy fetching.
- **The output is deterministic** except for `generatedAt` and `timingsMs`; `analyze` takes a `clock` to fix those too.

## Known limits
- **Imports are resolved from text.** Paths computed at run time, tsconfig `extends`, bundler aliases and Python 2
  implicit relative imports are missed, and a missed import can make a pair look like hidden coupling.
- **Only direct imports count.** A test that imports `../src` and exercises `effectScope.ts` through that index file has
  no import of `effectScope.ts`, so the pair is reported as hidden.
- Changelogs and author lists collect many "fixes", because fix commits also edit them.
- Files that came and went between two snapshots are not shown; a warning says how many.
- Git compares at most 1,000 x 1,000 files for inexact renames in one commit. Beyond that only exact renames are seen.
- `Co-authored-by` lines are not counted as authors.

## Tests
```sh
uv run pytest tests/engine          # builds small real repositories; no network
uv run ruff check . && uv run mypy
```
The central test replays randomly generated histories (merges, renames, swaps, deletions, symlinks) and compares the
result with `git ls-tree` at every main-line commit. `tests/engine/bench.py` measures speed on real clones; results are
in [docs/benchmarks/engine.md](../docs/benchmarks/engine.md).
