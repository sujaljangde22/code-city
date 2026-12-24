# Bug prediction: protocol

Written on 2026-12-23, before any feature, label or score was computed. Anything changed afterwards is
listed in [Changes](#changes) with the reason. Results are in [MODEL_CARD.md](MODEL_CARD.md).

## Question
At date `T`, which source files of a repository will be changed by at least one bug-fix commit in
`(T, T + 180 days]`? A method gives every candidate file a score, and is judged on its top 20.

## Time
- **One clock.** A commit counts from the moment it *lands* on the main branch. The landing time of
  mainline commit `k` is the largest committer time among mainline commits `0..k`, so it never goes
  backwards, even where rebases and wrong clocks left dates out of order. Commits from a merged branch
  land with their merge.
- **What is visible at `T`**: the mainline up to the last commit whose landing time is `<= T`. Features are
  computed from `read_history(repo, rev=<that commit>)`, so git itself never sees anything later. "Now" for
  a feature is the landing time of that commit, not `T`: the feature code receives no other date, and
  behaves the same way when it serves a live repository at HEAD.
- **Label window**: landing times in `(T, T + 180 d]`.
- **Cutoffs** (00:00 UTC on the 1st).
  Training: 2022-06, 2022-12, 2023-06, 2023-12, 2024-06, 2024-12. Test: 2025-06, 2025-12, 2026-06.
  The last training window ends on 2025-05-30, before the first test cutoff. No two windows overlap.
  The last test window ends on 2026-11-28, before the clones were made.

## Candidate files
Alive at `T`, in a parsed language (Python, JavaScript, TypeScript, JSX, TSX), not a test file. Language and
test status are the engine's, computed at `T`. Generated, vendored and minified files are already left
out by the engine. Every method ranks exactly the same candidates.

## Label
Positive if at least one *qualifying* commit in the label window changes the file.
A commit qualifies if the engine marks it `is_fix` (a rule on its message) and it touches at most 30 files.
Larger ones are usually sweeping edits (formatting, renames, licence headers) and say nothing about any one
file. A change counts if it adds or deletes at least one line and does not delete the file.
Pure renames do not count. Later paths are mapped back to the file that existed at `T` through the
engine's rename tracking.

The label is noisy: it means "touched by a commit that says it fixes something", not "contained a bug".

## Repositories
A pool of 55 well-known projects was written down by hand, one per organisation, no forks, without the six
preloaded cities or their organisations. It is in `codecity/ml/repos.py`. The rest is mechanical.
Per language, the pool is sorted by `sha256("codecity-ml-v1:" + name)` and walked in that order.
The first eligible repositories go to **test**, the next to **training**:

| | Python | JavaScript | TypeScript | total |
|---|---|---|---|---|
| test | 4 | 3 | 3 | 10 |
| training | 8 | 5 | 7 | 20 |

If a language runs out of eligible repositories, its training quota shrinks and is not refilled.

Eligible, judged only on data from before the first test cutoff (2025-06-01):
1. the bare clone without tags is at most 400 MB;
2. at least 60 candidate files at 2025-06-01;
3. at least 100 qualifying fix commits landed in the 24 months before 2025-06-01;
4. usable dates: at most 1 % of mainline commits have a landing time more than 30 days after their own
   committer time.

A training repository contributes a cutoff if it then had at least 60 candidates and 180 days of history.
A test repository contributes all three test cutoffs, whatever happens in them.

## Features
All from the history and the tree at `T`. Per file: lines, complexity, functions; commits in total and in
the last 30, 90 and 365 days; churn in total and in the last 365 days; qualifying fixes in total, in the
last 365 days, and weighted by recency (half-life 180 days); distinct authors; age; days since last change;
fan-in, fan-out; number of co-change partners.
Each is replaced by its percentile rank among the candidates of the same repository at the same `T` (ties
get the mean rank), so no scale carries over between repositories and nothing is fitted to normalise them.
One repository-level feature: the share of candidates changed by a qualifying fix in the 180 days *before*
`T`. It cannot change the order of files in a linear model; it is there for calibration.

## Methods
- **Baselines**: *largest files* (lines), *most-changed files* (commits up to `T`).
- **References**, not used in the shipping rule: *random* (its expected precision is the base rate) and
  *most past fixes*.
- **Models**: L2 logistic regression and histogram gradient boosting (scikit-learn). Every
  (repository, cutoff) pair has the same total weight, as in the metric.
- **Hyper-parameters** come from the training repositories only: five folds grouped by repository; a fold's
  model trains on the other folds up to cutoff 2023-12 and is scored on the held-out repositories at
  2024-06 and 2024-12. The criterion is mean average precision, which is less noisy than precision@20 on 20
  repositories.
- **The contender** is whichever model has the higher cross-validated average precision. It is named
  before the test set is opened. The other one is reported but cannot ship.
- The final fit uses all training pairs. The model that is evaluated is the model that ships; it is not
  refitted on test data.

## Metrics
- **precision@20** per test repository and cutoff, averaged over cutoffs within a repository, then over
  repositories. The denominator is always 20. Ties at the cut count at their expected value under random
  tie-breaking, for every method.
- Fewer than 20 positives: the pair stays in, and the ceiling `min(positives, 20) / 20` is reported next to it.
  No positives: every method scores 0.
- 95 % intervals: percentile bootstrap over repositories, 10,000 draws, seed 20261223. Differences are paired by
  repository. With ten repositories these intervals are somewhat too narrow, so wins and losses per
  repository and the range over leave-one-repository-out means are reported too. No p-values.
- Average precision (pairs with no positives left out, and counted), and for models the Brier score and a
  ten-bin reliability table.
- By language; three or four repositories per language support a description, not a conclusion.

## What ships
The contender ships only if, on the test repositories, its mean precision@20 is higher than that of the better of
the two baselines **and** the 95 % interval of the paired difference to that baseline lies above zero.
Otherwise the better baseline ships, and MODEL_CARD.md says so in its first paragraph.

## Declared secondary analyses
They cannot change what ships: precision@20 as a share of the ceiling; labels without the 30-file limit;
lines of code contained in each method's top 20; and the preloaded cities that meet the eligibility
rules, because those are what most visitors will see.

## Controls
- Features at `T` are byte-identical with and without later commits in the repository (automated test on a
  synthetic repository, and a check on real clones).
- Training label windows end before the first test cutoff (automated test on the real constants).
- Labels shuffled within each (repository, cutoff), then the whole pipeline rerun: precision must fall to the
  base rate.

## Changes
- 2026-12-23, before the repositories were drawn. Eligibility rule 4 looks at the dates of the whole main branch, not
  only those before 2025-06-01: one commit dated in the future hides everything that lands after it, and that
  can only be seen from the commits after it. It reads dates, never messages or files.
- 2026-12-24, after a first draw, before any model was fitted or any test label looked at. The engine's fix rule was
  finished later than expected: it now also requires that a commit changes the product, not only docs, tests or CI
  (see BUGFIX_LABELS.md). That moves both the labels and eligibility rule 3, so the repositories were drawn again
  from the same order with the final rule. Until then the only scores seen were those of the two baselines and
  "most past fixes" on sqlalchemy and dask at the last three *training* cutoffs, printed by a speed test. Both were
  training repositories in the first draw; the second put dask in the test set. Its test windows had not been
  looked at, and nothing was decided from those numbers.
- 2026-12-24, before the test repositories were opened. Three more engine definitions were finalised: `complexity`
  now also counts decision points outside functions; a pattern that hung on a common kind of tsconfig.json was
  replaced (found while extracting drizzle-orm); author names are cleaned slightly differently. The dataset was
  deleted and rebuilt from nothing afterwards; the draw does not depend on any of them. Before that, a trial run of
  the training code on 19 of the 20 training repositories (drizzle-orm was still missing) had shown its cross-validation
  scores. Nothing in this protocol, the features or the grid was changed because of them.
- None of these changes was a reaction to a result on the test repositories. They were opened once, after all of the
  above, and nothing was changed afterwards. (The evaluation was run a second time on identical inputs, to confirm that it
  reproduces.)
