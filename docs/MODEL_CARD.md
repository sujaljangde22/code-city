# Model card: which files will need a bug fix soon?

**Result.** Gradient boosting ships, by a small margin. On ten repositories it never saw, later in time than anything it
was trained on, **12.2 of its top 20 files** got a bug-fix commit in the next 180 days (precision@20 = 0.612).
Sorting files by number of commits gets 11.2 of 20 (0.558), sorting by size 11.0 (0.548), a random order 3.1 (0.155).
The gain over the better sort is **about one file in twenty**: +0.053, 95 % interval +0.004 to +0.104, better on 7
repositories and worse on 3.

That meets the rule fixed [in advance](ML_PROTOCOL.md), but only just:
- Leave out any one of seven of the ten repositories and the interval reaches below zero.
- A Student t interval on the same ten differences, computed afterwards, is -0.008 to +0.115.
- An exact sign-flip test on them, also computed afterwards, gives p = 0.096 against *most-changed files* and 0.115 against
  *largest files*. By the usual 0.05 convention neither gain is significant.
- It is not shown to beat a third one-line sort, *most past fixes* (0.583): +0.029, interval -0.004 to +0.063.

So: files that need fixes are easy to predict far better than chance, and most of that comes from plain counts. The
model adds a little.

## All methods on the unseen repositories
10 repositories, 3 cutoffs each, 24,699 ranked files.

| method | precision@20 | 95 % interval | share of ceiling | average precision | share of all lines in its top 20 |
|---|---|---|---|---|---|
| **Gradient boosting** (ships) | **0.612** | 0.485 to 0.750 | 0.665 | 0.509 | 31 % |
| Logistic regression | 0.587 | 0.470 to 0.720 | 0.642 | 0.502 | 31 % |
| Most past fixes (reference) | 0.583 | 0.452 to 0.725 | 0.637 | 0.438 | 28 % |
| Most-changed files (baseline) | 0.558 | 0.438 to 0.691 | 0.614 | 0.438 | 28 % |
| Largest files (baseline) | 0.548 | 0.465 to 0.640 | 0.607 | 0.452 | 36 % |
| Random order | 0.155 | 0.089 to 0.233 | 0.164 | 0.155 | 7 % |

The wide intervals in this table come from repositories being very different from each other. The paired differences
below compare methods on the same repositories and are what matters.

| model | against | mean difference | 95 % interval | mean without any one repository | wins / ties / losses |
|---|---|---|---|---|---|
| Gradient boosting | Most-changed files | +0.053 | +0.004 to +0.104 | +0.039 to +0.069 | 7 / 0 / 3 |
| Gradient boosting | Largest files | +0.063 | +0.002 to +0.138 | +0.033 to +0.080 | 7 / 0 / 3 |
| Gradient boosting | Most past fixes | +0.029 | -0.004 to +0.063 | +0.017 to +0.039 | 6 / 2 / 2 |
| Gradient boosting | Random order | +0.457 | +0.357 to +0.561 | +0.427 to +0.485 | 10 / 0 / 0 |
| Gradient boosting | Logistic regression | +0.025 | +0.003 to +0.052 | +0.015 to +0.031 | 8 / 0 / 2 |
| Logistic regression | Most-changed files | +0.028 | -0.010 to +0.063 | +0.017 to +0.043 | 6 / 2 / 2 |
| Logistic regression | Largest files | +0.038 | -0.020 to +0.110 | +0.009 to +0.052 | 6 / 0 / 4 |

Ten repositories support "clearly better than chance" and "probably a little better than counting commits".
They do not support a ranking of the methods in the middle of the table, or any claim about one language.

## By repository
Mean precision@20 over the cutoffs 2025-06, 2025-12 and 2026-06. The ceiling is below 1 where fewer than 20 files got a
fix (8 of the 30 pairs).

| repository | language | candidates | files fixed | ceiling | largest | most changed | most past fixes | logistic | boosting | random |
|---|---|---|---|---|---|---|---|---|---|---|
| borgbackup/borg | Python | 90 / 102 / 116 | 17 / 30 / 66 | 0.95 | 0.62 | 0.53 | 0.54 | 0.57 | 0.58 | 0.35 |
| locustio/locust | Python | 189 / 213 / 213 | 12 / 6 / 24 | 0.63 | 0.38 | 0.36 | 0.40 | 0.42 | 0.40 | 0.07 |
| yt-dlp/yt-dlp | Python | 1133 / 1144 / 1151 | 84 / 47 / 50 | 1.00 | 0.58 | 0.43 | 0.55 | 0.50 | 0.62 | 0.05 |
| dask/dask | Python | 186 / 184 / 185 | 13 / 10 / 18 | 0.68 | 0.37 | 0.32 | 0.32 | 0.32 | 0.28 | 0.07 |
| nodejs/undici | JavaScript | 199 / 212 / 221 | 47 / 72 / 89 | 1.00 | 0.75 | 0.75 | 0.82 | 0.80 | 0.83 | 0.33 |
| eslint/eslint | JavaScript | 478 / 479 / 478 | 54 / 25 / 61 | 1.00 | 0.45 | 0.35 | 0.40 | 0.48 | 0.53 | 0.10 |
| sveltejs/svelte | JavaScript | 416 / 442 / 445 | 140 / 142 / 137 | 1.00 | 0.82 | 0.88 | 0.93 | 0.95 | 0.97 | 0.32 |
| payloadcms/payload | TypeScript | 3750 / 4294 / 4480 | 595 / 457 / 626 | 1.00 | 0.53 | 0.83 | 0.87 | 0.83 | 0.87 | 0.13 |
| reduxjs/redux-toolkit | TypeScript | 554 / 563 / 588 | 15 / 10 / 35 | 0.75 | 0.42 | 0.41 | 0.31 | 0.38 | 0.40 | 0.03 |
| TanStack/query | TypeScript | 689 / 696 / 809 | 34 / 45 / 114 | 1.00 | 0.57 | 0.72 | 0.69 | 0.62 | 0.63 | 0.08 |

| language | repositories | largest | most changed | most past fixes | logistic | boosting | random |
|---|---|---|---|---|---|---|---|
| Python | 4 | 0.49 | 0.41 | 0.45 | 0.45 | 0.47 | 0.14 |
| JavaScript | 3 | 0.67 | 0.66 | 0.72 | 0.74 | 0.78 | 0.25 |
| TypeScript | 3 | 0.51 | 0.65 | 0.62 | 0.61 | 0.63 | 0.08 |

The model's advantage is a JavaScript one in this sample. In Python the largest files did slightly better, in TypeScript
the most-changed ones.

## Data
- **Task**: at a date `T`, rank the source files that exist (Python, JS, TS; no tests) by how likely a bug-fix commit
  is to change them in `(T, T + 180 days]`. A bug-fix commit is what the engine's message rule says it is; see
  [BUGFIX_LABELS.md](BUGFIX_LABELS.md).
- **Training**: 20 repositories, cutoffs every six months from 2022-06 to 2024-12, 118 (repository, cutoff) pairs, 73,489
  rows, 13.8 % positive on average. The last label window closes on 2025-05-30.
- **Test**: 10 other repositories, cutoffs from 2025-06-01. Split and order came from a hash of the names, not from us.
- All repositories, their pinned commits, and the 18 rejected from the pool, with reasons, are in
  `backend/src/codecity/ml/manifest.json`. Everything measured is in [benchmarks/ml.json](benchmarks/ml.json).

## Model
200 trees with at most four leaves, learning rate 0.05, on 18 per-file numbers turned into ranks within the repository
(size, complexity, commits, churn, past fixes, authors, age, imports, coupling) and one repository-level number, the share of
files fixed in the past 180 days. It splits most often on that share, then on lines, coupling, fan-in and recent fixes.
It was named the contender on training repositories alone, where it scored 0.657 in cross-validation against 0.645 for
logistic regression and 0.576 for the largest files. It is stored as JSON and evaluated with numpy.

The score reads as a probability, roughly. On the test repositories it runs low: files given 14 % were fixed 19 % of the
time, 24 % became 36 %, 45 % became 54 %. The full table is in `ml.json`.

## Is there a leak?
What was tried in order to break the result:
- **Future removed for real.** For all 30 test pairs, only the commits up to the cutoff were copied to an empty repository
  and the features computed there. All 30 are byte-identical to the dataset (`python -m codecity.ml.verify`).
- **Shuffled labels.** The whole cross-validation on shuffled labels, 20 times: 0.126 on average for boosting and 0.124
  for logistic regression, against a base rate of 0.125. The final model against shuffled test labels: 0.152 against 0.155.
- **Labels recomputed another way**, from plain `git log --name-only` without the engine's history or rename tracking:
  80 of 24,699 labels differ. 74 of them are in payload, and each of those files was moved or deleted during the window.
- **No feature is too good.** The best single column on the test set is churn, at 0.585.
- **The biggest wins by hand** (eslint +0.18, yt-dlp +0.18). Every file on which model and commit count disagree
  was looked up in `git log`; each hit has a commit in the window that says it fixes something. The reason for the wins is dull: "most changed" is full of files that were busy years ago and are
  frozen now (eslint's formatting rules) or change without having bugs (yt-dlp's `version.py`). In the last eslint window, 7 of
  the 13 hits come from a single commit that touched many files, so that win is less solid than it looks.
- **The biggest loss** (TanStack/query, -0.08): the model preferred the young `lit-query` package to old, busy files that
  did get fixes.

## Limitations
- **"Touched by a fix" is not "contains a bug".** A fix may change a type file or a caller of the broken code. Bugs nobody
  fixed or reported in the window count as negatives.
- **Labels come from commit messages.** In a hand check about 85 % of the commits called fixes were fixes, and it varies by
  project. A team that writes `fix:` on everything looks buggier. "fix!: remove deprecated methods" counts as a fix.
- **Popular, active, well-kept projects only.** The pool was written by hand from well-known names; projects with fewer than
  100 fixes in two years or 60 source files were excluded. Of the six preloaded cities only Vue and Django qualify.
  **For Flask, Requests, Express and one-more-loop the model is outside the range it was tested on.**
- **Precision@20 hides** how much code that is: the top 20 hold 31 % of the lines on average, so a reviewer who reads by
  the line gains far less than "12 of 20" suggests. It also ignores order inside the 20, says nothing about file 21, and says
  nothing about how many fixed files are missed.
- **Activity predicts activity.** Much of the signal is "this file will be worked on". The model does not know why.
- The bootstrap over ten repositories gives intervals that are somewhat too narrow.

## On the preloaded cities
Precision@20 on the two that meet the eligibility rules; declared beforehand as a side analysis, not used for any decision.

| city | largest | most changed | most past fixes | logistic | boosting | random |
|---|---|---|---|---|---|---|
| vuejs/core | 0.68 | 0.58 | 0.75 | 0.70 | 0.75 | 0.22 |
| django/django | 0.73 | 0.64 | 0.70 | 0.80 | 0.73 | 0.11 |

## Reading the smoke
You may conclude: this file looks like those that get fix commits, more so than its neighbours. If the 20 smokiest files
of an active project are listed, expect roughly 12 to be touched by a fix within six months.

You should not conclude that a smoking file has a bug, that its authors did bad work, that a file without smoke is safe, or
that one city is buggier than another. For a repository whose last commit is old, the six months start at that commit.

## Reproduce
```sh
cd backend
uv run python -m codecity.ml.dataset    # clones, extracts, caches in data/ml (pinned commits)
uv run python -m codecity.ml.train      # cross-validation, contender, shuffled control
uv run python -m codecity.ml.evaluate   # test set, shipping rule, ml.json, predictor.json
uv run python -m codecity.ml.verify     # the leak check on real clones
```
With clones in place and three processes on a busy laptop these took 415 s (2 s when cached), 74 s, 2 s and 183 s. A second run of training and evaluation gave the same model
and the same numbers to the last digit.
