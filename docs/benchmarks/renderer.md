# Renderer benchmarks

Written by `npm run bench` (in `web/`) on 2026-12-24. Do not edit by hand.

- Apple M5, 16 GB, darwin 27.2.0, Chrome 159.0.8154.113
- GPU as reported by the driver: `ANGLE (Apple, ANGLE Metal Renderer: Apple M5, Unspecified Version)`
- 1920 x 1080, one device pixel per CSS pixel, quality tier pinned to "high"
- Load average when it started: 1.8 on 10 cores. Other work on the machine makes every number here worse
- Cities called *synthetic* are generated (`web/bench/synthetic.ts`); the others are real repositories

## What a frame costs

**Frame** is the time from the first line of the frame's JavaScript until the GPU has finished its last pixel, forced by
reading one pixel back. In the app CPU and GPU overlap, so this is an upper bound for what a frame costs. 60 frames a
second need less than 16.67 ms.

A GPU slows its clock down as soon as it has nothing to do, and the same frame then takes up to twice as long. So frames
are drawn back to back without a pause, each turn starts with uncounted frames until the clock is up, and the scenarios
take turns: 4 rounds of 40 frames each. An earlier version of this page paused between frames and measured each scenario
once. Its numbers were mostly the clock's and cannot be compared with these. GPU timer queries are left out for the same
reason: they count time at whatever clock the GPU happens to run.

Small cities still show single slow frames, in other scenarios on every run and up to 23 ms, while the large ones stay even. On
24 December 2026 vuejs/core was no worse after 12 other cities than in a new browser, so nothing piles up. The likely reason is
the same clock, which a small city does not keep busy; that was not proven. In the app's own loop, three runs with vuejs/core had
no late frame in 3,615.

| scenario | what happens |
|---|---|
| orbit | the camera circles the city |
| playback | the camera is still, time runs through all snapshots (shadows are redrawn every frame) |
| walk | running along a street at eye level |
| pick | orbiting while asking for the building under a moving cursor as often as possible |
| everything | orbiting, playback, picking and a selected file with its roads and tunnels |

| city | scenario | frame median ms | frame p95 ms | draw calls | triangles |
|---|---|--:|--:|--:|--:|
| synthetic, 1,000 files | orbit | 4.50 | 11.90 | 151 | 100,135 |
| synthetic, 1,000 files | playback | 4.60 | 11.90 | 214 | 133,927 |
| synthetic, 1,000 files | walk | 4.40 | 7.60 | 81 | 63,701 |
| synthetic, 1,000 files | pick | 4.30 | 4.80 | 162 | 105,655 |
| synthetic, 1,000 files | everything | 4.80 | 10.70 | 228 | 145,387 |
| synthetic, 5,000 files | orbit | 5.00 | 5.60 | 165 | 480,545 |
| synthetic, 5,000 files | playback | 5.20 | 5.90 | 235 | 627,665 |
| synthetic, 5,000 files | walk | 4.10 | 4.20 | 69 | 219,125 |
| synthetic, 5,000 files | pick | 4.90 | 5.10 | 178 | 504,857 |
| synthetic, 5,000 files | everything | 6.10 | 19.70 | 251 | 695,773 |
| synthetic, 10,000 files | orbit | 6.40 | 9.80 | 165 | 944,849 |
| synthetic, 10,000 files | playback | 6.30 | 7.40 | 235 | 1,242,257 |
| synthetic, 10,000 files | walk | 4.60 | 5.20 | 59 | 335,717 |
| synthetic, 10,000 files | pick | 6.10 | 7.00 | 176 | 976,817 |
| synthetic, 10,000 files | everything | 7.00 | 8.20 | 248 | 1,356,161 |
| django/django | orbit | 5.70 | 8.70 | 165 | 694,247 |
| django/django | playback | 5.80 | 6.70 | 235 | 915,707 |
| django/django | walk | 4.70 | 6.10 | 60 | 252,381 |
| django/django | pick | 5.60 | 7.20 | 175 | 738,467 |
| django/django | everything | 7.20 | 8.80 | 247 | 1,032,419 |
| expressjs/express | orbit | 4.10 | 12.20 | 99 | 65,539 |
| expressjs/express | playback | 3.90 | 4.50 | 131 | 85,915 |
| expressjs/express | walk | 4.20 | 5.50 | 54 | 41,203 |
| expressjs/express | pick | 4.00 | 4.30 | 110 | 78,475 |
| expressjs/express | everything | 4.00 | 11.80 | 148 | 106,391 |
| pallets/flask | orbit | 8.50 | 11.60 | 86 | 45,413 |
| pallets/flask | playback | 4.10 | 11.80 | 113 | 56,513 |
| pallets/flask | walk | 4.50 | 5.80 | 49 | 28,739 |
| pallets/flask | pick | 4.20 | 4.60 | 96 | 52,217 |
| pallets/flask | everything | 4.60 | 5.90 | 127 | 70,769 |
| psf/requests | orbit | 3.40 | 13.30 | 83 | 39,747 |
| psf/requests | playback | 4.00 | 4.60 | 112 | 45,363 |
| psf/requests | walk | 5.20 | 5.60 | 78 | 37,577 |
| psf/requests | pick | 4.60 | 6.00 | 94 | 44,751 |
| psf/requests | everything | 4.30 | 14.10 | 126 | 58,875 |
| sujaljangde22/one-more-loop | orbit | 3.80 | 4.10 | 24 | 4,035 |
| sujaljangde22/one-more-loop | playback | 4.90 | 7.50 | 25 | 3,915 |
| sujaljangde22/one-more-loop | walk | 6.60 | 10.40 | 23 | 3,911 |
| sujaljangde22/one-more-loop | pick | 4.10 | 4.60 | 25 | 4,635 |
| sujaljangde22/one-more-loop | everything | 4.10 | 4.50 | 29 | 5,315 |
| vuejs/core | orbit | 5.80 | 8.00 | 133 | 89,093 |
| vuejs/core | playback | 5.70 | 6.50 | 187 | 117,005 |
| vuejs/core | walk | 6.50 | 7.80 | 76 | 50,165 |
| vuejs/core | pick | 6.70 | 16.60 | 147 | 96,893 |
| vuejs/core | everything | 8.60 | 10.20 | 203 | 134,773 |

## At the display's rate

The app's own loop, 4 seconds per scenario. *Interval* is the time between two frames on screen; a frame is *late* when it
comes at least half a period after its turn.

| city | scenario | frames | interval median ms | interval p95 ms | late frames |
|---|---|--:|--:|--:|--:|
| synthetic, 10,000 files | orbit | 241 | 16.70 | 16.70 | 0 |
| synthetic, 10,000 files | playback | 241 | 16.70 | 16.70 | 0 |
| synthetic, 10,000 files | walk | 241 | 16.70 | 16.80 | 0 |
| synthetic, 10,000 files | pick | 241 | 16.70 | 16.80 | 0 |
| synthetic, 10,000 files | everything | 241 | 16.70 | 16.80 | 0 |
| django/django | orbit | 241 | 16.70 | 16.70 | 0 |
| django/django | playback | 241 | 16.70 | 16.70 | 0 |
| django/django | walk | 241 | 16.70 | 16.70 | 0 |
| django/django | pick | 241 | 16.70 | 16.70 | 0 |
| django/django | everything | 240 | 16.70 | 16.80 | 1 |

## Loading

Decoding runs on the main thread, layout and expansion in a worker. *Longest task* is the longest time the main thread
was blocked while the city was loading. *Texture* is the state texture; *heap* is the page's JavaScript heap afterwards.

| city | files | file KB | decode ms | layout ms | expand ms | until ready ms | longest task ms | texture MB | heap MB |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| synthetic, 1,000 files | 1,000 | 273 | 0.90 | 1.70 | 4.80 | 108.10 | 67.00 | 0.5 | 9.9 |
| synthetic, 5,000 files | 5,000 | 1330 | 1.40 | 2.20 | 13.00 | 71.60 | 0.00 | 2.3 | 21.7 |
| synthetic, 10,000 files | 10,000 | 2656 | 2.60 | 2.30 | 23.60 | 85.00 | 0.00 | 4.6 | 60.5 |
| django/django | 7,429 | 2098 | 3.30 | 2.50 | 17.10 | 73.20 | 0.00 | 3.4 | 38.6 |
| expressjs/express | 675 | 134 | 0.60 | 0.30 | 3.30 | 40.80 | 0.00 | 0.3 | 24.5 |
| pallets/flask | 436 | 121 | 0.40 | 0.30 | 1.30 | 44.10 | 0.00 | 0.2 | 9.7 |
| psf/requests | 364 | 95 | 0.40 | 0.30 | 0.60 | 26.10 | 0.00 | 0.2 | 9.3 |
| sujaljangde22/one-more-loop | 10 | 2 | 0.00 | 0.10 | 0.00 | 22.10 | 0.00 | 0.0 | 10.5 |
| vuejs/core | 862 | 300 | 0.80 | 0.20 | 2.40 | 42.70 | 0.00 | 0.4 | 9.8 |
