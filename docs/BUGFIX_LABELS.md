# How good is the bug-fix classifier?

`backend/src/codecity/engine/bugfix.py` decides from a commit's message and changed paths whether it fixes a
bug. Everything called "fixes" in the city, and the target of the prediction model, depends on it, so it was
checked by hand.

**The labels were made by an AI agent, not a human.** It read every sampled message, the list of changed files
and, where those left doubt, the diff. Take the numbers as an estimate by one careful reader.

## Method
- Five repositories; from each, 15 random commits the classifier calls a fix and 15 it does not: 150 in total.
  Merge commits are never counted and were not sampled.
- The sample was shuffled and the predictions were hidden while labelling. They are not hard to guess from the
  message, so this is only partly blind.
- A commit is a bug fix if it corrects wrong behaviour of the project's own product, public types included. Docs,
  examples, tests, CI, features, refactoring, dependency updates and reverts are not.
- Commits seen while the rules were written were excluded from the sample.

## Result
| repository | called a fix | right | not called a fix | missed fixes |
|---|--:|--:|--:|--:|
| pallets/flask | 177 | 11 / 15 | 3,655 | 1 / 15 |
| psf/requests | 325 | 13 / 15 | 4,560 | 0 / 15 |
| expressjs/express | 307 | 13 / 15 | 5,394 | 0 / 15 |
| vuejs/core | 2,199 | 15 / 15 | 5,143 | 0 / 15 |
| django/django | 7,745 | 12 / 15 | 26,874 | 0 / 15 |

- **Precision**: 64 of 75 commits called a fix are one (**0.85**). Weighted by how many commits each repository
  has, 0.84 (95% bootstrap interval 0.70 to 0.99). It differs by project: 15/15 in vuejs/core, which uses `fix:`
  prefixes, 11/15 in flask.
- **Recall**: 1 of 75 commits not called a fix is one, which gives a weighted estimate of 0.97. **Do not lean on
  it.** Most commits are not fixes, so a small miss rate hides many fixes: 0 missed in 15 is compatible with a miss
  rate of up to 18%, and at that rate recall in django/django would be 0.56.
- 12 labels were uncertain (marked `?` below). If all of them went against the classifier, weighted precision would be
  0.79 and recall 0.82.
- One of them (54, "keep json None" in psf/requests) was recorded as "not a fix" when scoring and as "a fix" in the
  labelling notes. Counted as a fix, it is a second miss and weighted recall is 0.94 instead of 0.97.

Typical false positives: Django writes "Fixed #n --" on every ticket, features included; and vague messages
such as "Fix some literals". Django also makes up most of the weight, so its 12/15 dominates the average.

## What was changed because of a sample
An earlier version used the message alone. On its own sample of 150 (same method, other commits) 59 of 75 calls
were right (0.79), and 10 of the 16 errors touched only docs, examples or tests. The rule that a fix must
change the product was added, that sample was retired, and the result above comes from a fresh one.

| repository (retired sample) | called a fix | right | not called a fix | missed fixes |
|---|--:|--:|--:|--:|
| pallets/flask | 292 | 8 / 15 | 3,540 | 2 / 15 |
| psf/requests | 421 | 10 / 15 | 4,464 | 1 / 15 |
| expressjs/express | 342 | 12 / 15 | 5,359 | 0 / 15 |
| vuejs/core | 2,203 | 15 / 15 | 5,139 | 0 / 15 |
| django/django | 9,059 | 14 / 15 | 25,560 | 0 / 15 |

After the final scoring, only a length limit was added (10,000 characters of a message, 500 of its subject), because
some patterns are slow on huge hostile messages. It changes the answer for none of the 56,379 non-merge commits in
these five repositories, so the numbers above describe the code as it is.

Two of the 11 false positives (27 and 68) touch only a folder called `testsuite/`, which is not recognised as tests.
Fixing that now would be tuning on the scored sample, so it is left as a known error. Whoever fixes it should draw a
new sample.

## The final sample
| # | repository | commit | classifier | label |
|--:|---|---|---|---|
| 1 | django/django | `bc7668eb515b` | - | - |
| 2 | pallets/flask | `826514b8eb18` | - | - |
| 3 | pallets/flask | `36f105c2932a` | - | - |
| 4 | expressjs/express | `2f762265a841` | - | - ? |
| 5 | django/django | `ee1ddcbab9f2` | - | - |
| 6 | psf/requests | `8a2014e265d6` | fix | fix ? |
| 7 | pallets/flask | `51a89bf35ec6` | fix | fix |
| 8 | expressjs/express | `f4d7a5e9171c` | fix | fix |
| 9 | psf/requests | `6e76ab7188b2` | fix | fix |
| 10 | vuejs/core | `a9e3fa4e21c1` | - | - |
| 11 | expressjs/express | `2f2a652bc942` | fix | fix |
| 12 | expressjs/express | `5e56446d269b` | - | - ? |
| 13 | django/django | `931c60c5216b` | fix | fix |
| 14 | psf/requests | `a02069ec9e05` | - | - ? |
| 15 | vuejs/core | `1af353171957` | fix | fix |
| 16 | vuejs/core | `cdac12161ec2` | fix | fix |
| 17 | vuejs/core | `4a100828de32` | - | - |
| 18 | pallets/flask | `e63ead4208c1` | - | - |
| 19 | expressjs/express | `e1da383aed5d` | - | - |
| 20 | django/django | `a205fe9378fa` | - | - |
| 21 | psf/requests | `f89b5a5d90d7` | fix | fix |
| 22 | django/django | `b8244c654c85` | fix | fix |
| 23 | psf/requests | `8ed941fa6991` | fix | fix ? |
| 24 | vuejs/core | `51aebda6e1c3` | - | - |
| 25 | django/django | `fcfbf08abe3e` | - | - |
| 26 | expressjs/express | `cf41a8f25434` | fix | fix |
| 27 | pallets/flask | `d094d5b6fc86` | fix | - |
| 28 | pallets/flask | `b707bf443afe` | fix | fix |
| 29 | psf/requests | `23ee58d6ec47` | fix | fix |
| 30 | expressjs/express | `3bdc77ca915c` | - | - |
| 31 | django/django | `163a34ce4bc1` | fix | fix |
| 32 | psf/requests | `3b86c3c0e34e` | - | - |
| 33 | pallets/flask | `bd473c158788` | fix | fix |
| 34 | vuejs/core | `5913e01d6b7a` | - | - |
| 35 | django/django | `6bd07383c0b0` | fix | fix |
| 36 | django/django | `4cfe6ba6a3d1` | - | - |
| 37 | pallets/flask | `224367fe98a0` | fix | fix |
| 38 | expressjs/express | `934ffd0731af` | fix | fix |
| 39 | vuejs/core | `9f24195d2ce2` | fix | fix |
| 40 | expressjs/express | `0d77305a1adf` | fix | fix |
| 41 | pallets/flask | `a293b99b219c` | fix | fix |
| 42 | expressjs/express | `285500488d62` | - | - |
| 43 | expressjs/express | `d5e5647bbaef` | fix | fix |
| 44 | pallets/flask | `cbcd15c3b55c` | - | - |
| 45 | psf/requests | `52a95cb93ab8` | fix | fix |
| 46 | psf/requests | `fe7348cc530f` | fix | - ? |
| 47 | django/django | `f30c7e381c94` | - | - |
| 48 | django/django | `c86a3d80a25a` | fix | fix |
| 49 | django/django | `41b31b4d09c2` | - | - |
| 50 | expressjs/express | `4dd970578a5e` | fix | - ? |
| 51 | psf/requests | `1e253cd0b35c` | - | - |
| 52 | psf/requests | `1de14e6a93d2` | fix | fix |
| 53 | django/django | `61a8de6f4f54` | fix | - |
| 54 | psf/requests | `7ec0170a006e` | - | - ? |
| 55 | psf/requests | `35045e851a75` | - | - |
| 56 | psf/requests | `ea99d5e0d962` | - | - |
| 57 | vuejs/core | `a6e2b1052a4d` | fix | fix |
| 58 | psf/requests | `ec109c9ac89b` | fix | fix |
| 59 | django/django | `cc2269350548` | fix | fix |
| 60 | pallets/flask | `1fbeb337c467` | fix | - |
| 61 | django/django | `88f2f0b39d05` | - | - |
| 62 | pallets/flask | `7df3524bb9f2` | - | - |
| 63 | psf/requests | `f5a7aefc2dc1` | fix | fix ? |
| 64 | django/django | `1a2a7cc01e7c` | - | - |
| 65 | psf/requests | `a0ffeaa56e52` | - | - |
| 66 | vuejs/core | `3a55c3e4217f` | - | - |
| 67 | pallets/flask | `aa13521d42bf` | - | fix ? |
| 68 | pallets/flask | `05f66ad73543` | fix | - |
| 69 | vuejs/core | `8f4bc858eacd` | - | - |
| 70 | django/django | `24a190d53c2e` | - | - |
| 71 | expressjs/express | `74beeac0718c` | fix | fix |
| 72 | vuejs/core | `0bced13ee5c5` | fix | fix |
| 73 | psf/requests | `84e89429f041` | fix | fix |
| 74 | psf/requests | `9a8a826f226e` | fix | fix |
| 75 | psf/requests | `46188256ee59` | - | - |
| 76 | expressjs/express | `bab095e5b52b` | fix | fix |
| 77 | vuejs/core | `fff7b864f429` | - | - |
| 78 | django/django | `00a84fc6f3bb` | - | - |
| 79 | pallets/flask | `280d8659601a` | fix | fix |
| 80 | expressjs/express | `b40e74d6b6a3` | fix | fix |
| 81 | django/django | `985dcdb4b228` | - | - |
| 82 | expressjs/express | `624cf93e2e1e` | fix | fix |
| 83 | pallets/flask | `7233a3e0a223` | - | - |
| 84 | psf/requests | `055f7c1eb617` | fix | - |
| 85 | vuejs/core | `9e9d2644127a` | - | - |
| 86 | vuejs/core | `7a068d1040b8` | - | - |
| 87 | django/django | `c6a2bd9b962a` | fix | fix |
| 88 | expressjs/express | `9cbbc8ae74c6` | - | - |
| 89 | pallets/flask | `c38499bbf26c` | fix | fix |
| 90 | vuejs/core | `d9bd436b1aad` | - | - |
| 91 | vuejs/core | `c1375da45f04` | - | - |
| 92 | vuejs/core | `68de9f408a2e` | fix | fix |
| 93 | expressjs/express | `426e80d4c36b` | - | - |
| 94 | expressjs/express | `76691bfd6b85` | - | - |
| 95 | pallets/flask | `63893a427bd0` | - | - |
| 96 | pallets/flask | `5f7f3b17dfe2` | fix | fix |
| 97 | psf/requests | `e6448578776f` | - | - |
| 98 | django/django | `01c392623d98` | fix | fix |
| 99 | vuejs/core | `9be1315ae058` | - | - |
| 100 | psf/requests | `7962c12451b7` | - | - |
| 101 | pallets/flask | `76e2f9cd0396` | fix | fix |
| 102 | expressjs/express | `98d17e2293fe` | fix | fix |
| 103 | pallets/flask | `3491465d55f0` | - | - |
| 104 | psf/requests | `e715d7184b98` | fix | fix |
| 105 | vuejs/core | `8f89be88faaa` | - | - ? |
| 106 | pallets/flask | `3a8cc3766363` | - | - |
| 107 | django/django | `68c074200807` | fix | - |
| 108 | vuejs/core | `b7cfa6f53952` | fix | fix |
| 109 | expressjs/express | `c9d9ed3493b7` | fix | fix |
| 110 | psf/requests | `89f0eb91b396` | - | - |
| 111 | vuejs/core | `9acc9a1fa838` | fix | fix |
| 112 | expressjs/express | `25c8883e4991` | - | - |
| 113 | expressjs/express | `c5b8d55a6a94` | - | - |
| 114 | expressjs/express | `1a5c32f3ef43` | - | - |
| 115 | psf/requests | `4ce644079570` | - | - |
| 116 | vuejs/core | `c61e7674221c` | fix | fix |
| 117 | psf/requests | `8a4d5c468330` | - | - |
| 118 | expressjs/express | `b04f3eeede36` | - | - |
| 119 | vuejs/core | `5bfcad155b44` | fix | fix |
| 120 | django/django | `08c5a787262c` | fix | fix |
| 121 | pallets/flask | `047efac537ab` | - | - |
| 122 | django/django | `a68e8565cdd4` | - | - |
| 123 | pallets/flask | `4ff9493e5765` | - | - |
| 124 | vuejs/core | `a045acda2405` | fix | fix |
| 125 | vuejs/core | `e2d323538e71` | fix | fix |
| 126 | pallets/flask | `6fca662c8417` | fix | fix |
| 127 | vuejs/core | `9dc816d63468` | fix | fix |
| 128 | django/django | `d95e91b380a7` | - | - |
| 129 | vuejs/core | `e8e3ec6ca739` | - | - |
| 130 | vuejs/core | `9cf75258c866` | fix | fix |
| 131 | expressjs/express | `dd311d759d2c` | - | - |
| 132 | pallets/flask | `af3c24c7dff2` | - | - |
| 133 | pallets/flask | `81c9b3570b70` | - | - |
| 134 | psf/requests | `8e0a532cad39` | - | - |
| 135 | vuejs/core | `746352a14d62` | fix | fix |
| 136 | expressjs/express | `4b996651aff1` | fix | fix |
| 137 | pallets/flask | `8fdab74cc80c` | fix | - |
| 138 | django/django | `16c5cec9c149` | fix | fix |
| 139 | vuejs/core | `2a7f2570dbae` | - | - |
| 140 | pallets/flask | `789715adb994` | fix | fix |
| 141 | psf/requests | `730c0e2e2bef` | fix | fix |
| 142 | pallets/flask | `dfd3619d6f87` | - | - |
| 143 | django/django | `7732f942a98a` | fix | - |
| 144 | django/django | `ee005328c8ee` | fix | fix ? |
| 145 | django/django | `27322df99527` | - | - |
| 146 | expressjs/express | `33959ed350bb` | - | - |
| 147 | expressjs/express | `77febd21defd` | fix | - |
| 148 | django/django | `c6f81b383251` | fix | fix |
| 149 | expressjs/express | `2cd372e34cd6` | - | - |
| 150 | psf/requests | `1359094cc8a4` | - | - |
