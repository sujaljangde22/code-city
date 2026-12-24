# Renderer benchmarks

Written by `npm run bench` (in `web/`) on 2026-12-24. Do not edit by hand.

- Apple M5, 16 GB, darwin 27.2.0, Chrome 159.0.8154.113
- GPU as reported by the driver: `ANGLE (Apple, ANGLE Metal Renderer: Apple M5, Unspecified Version)`
- 1920 x 1080, one device pixel per CSS pixel, quality tier pinned to "high"
- Load average when it started: 6.8 on 10 cores. Other work on the machine makes every number here worse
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

| scenario | what happens |
|---|---|
| orbit | the camera circles the city |
| playback | the camera is still, time runs through all snapshots (shadows are redrawn every frame) |
| walk | running along a street at eye level |
| pick | orbiting while asking for the building under a moving cursor as often as possible |
| everything | orbiting, playback, picking and a selected file with its roads and tunnels |

| city | scenario | frame median ms | frame p95 ms | draw calls | triangles |
|---|---|--:|--:|--:|--:|
| synthetic, 1,000 files | orbit | 8.60 | 10.50 | 151 | 100,135 |
| synthetic, 1,000 files | playback | 9.00 | 11.50 | 214 | 133,927 |
| synthetic, 1,000 files | walk | 9.30 | 12.30 | 81 | 63,701 |
| synthetic, 1,000 files | pick | 8.70 | 12.00 | 162 | 105,655 |
| synthetic, 1,000 files | everything | 9.20 | 11.50 | 228 | 145,387 |
| synthetic, 5,000 files | orbit | 10.20 | 14.50 | 165 | 480,545 |
| synthetic, 5,000 files | playback | 11.30 | 14.10 | 235 | 627,665 |
| synthetic, 5,000 files | walk | 8.30 | 12.30 | 69 | 219,125 |
| synthetic, 5,000 files | pick | 10.90 | 13.80 | 178 | 504,857 |
| synthetic, 5,000 files | everything | 11.80 | 14.80 | 251 | 695,773 |
| synthetic, 10,000 files | orbit | 11.70 | 14.40 | 165 | 944,849 |
| synthetic, 10,000 files | playback | 13.10 | 16.60 | 235 | 1,242,257 |
| synthetic, 10,000 files | walk | 9.90 | 13.00 | 59 | 335,717 |
| synthetic, 10,000 files | pick | 11.60 | 15.00 | 176 | 976,817 |
| synthetic, 10,000 files | everything | 12.70 | 15.00 | 248 | 1,356,161 |
| django/django | orbit | 10.70 | 12.50 | 165 | 694,247 |
| django/django | playback | 11.10 | 13.40 | 235 | 915,707 |
| django/django | walk | 9.10 | 11.80 | 60 | 252,381 |
| django/django | pick | 10.70 | 12.50 | 175 | 738,467 |
| django/django | everything | 12.00 | 14.60 | 247 | 1,032,419 |
| expressjs/express | orbit | 8.70 | 11.80 | 99 | 65,539 |
| expressjs/express | playback | 7.90 | 9.70 | 131 | 85,915 |
| expressjs/express | walk | 8.30 | 10.40 | 54 | 41,203 |
| expressjs/express | pick | 8.20 | 10.20 | 110 | 78,475 |
| expressjs/express | everything | 8.90 | 11.40 | 148 | 106,391 |
| pallets/flask | orbit | 7.40 | 8.80 | 86 | 45,413 |
| pallets/flask | playback | 8.20 | 10.80 | 113 | 56,513 |
| pallets/flask | walk | 7.90 | 9.70 | 49 | 28,739 |
| pallets/flask | pick | 7.50 | 9.30 | 96 | 52,217 |
| pallets/flask | everything | 7.80 | 9.30 | 127 | 70,769 |
| psf/requests | orbit | 5.90 | 7.60 | 83 | 39,747 |
| psf/requests | playback | 7.10 | 9.10 | 112 | 45,363 |
| psf/requests | walk | 8.30 | 10.10 | 78 | 37,577 |
| psf/requests | pick | 6.30 | 8.40 | 94 | 44,751 |
| psf/requests | everything | 6.90 | 9.20 | 126 | 58,875 |
| sujaljangde22/one-more-loop | orbit | 5.70 | 7.40 | 24 | 4,035 |
| sujaljangde22/one-more-loop | playback | 6.50 | 8.40 | 25 | 3,915 |
| sujaljangde22/one-more-loop | walk | 7.50 | 9.70 | 23 | 3,911 |
| sujaljangde22/one-more-loop | pick | 5.70 | 7.20 | 25 | 4,635 |
| sujaljangde22/one-more-loop | everything | 6.50 | 8.60 | 29 | 5,315 |
| vuejs/core | orbit | 8.90 | 11.40 | 133 | 89,093 |
| vuejs/core | playback | 8.10 | 10.60 | 187 | 117,005 |
| vuejs/core | walk | 8.00 | 10.00 | 76 | 50,165 |
| vuejs/core | pick | 7.80 | 9.80 | 147 | 96,893 |
| vuejs/core | everything | 8.20 | 10.80 | 203 | 134,773 |

## At the display's rate

The app's own loop, 4 seconds per scenario. *Interval* is the time between two frames on screen; a frame is *late* when it
comes at least half a period after its turn.

| city | scenario | frames | interval median ms | interval p95 ms | late frames |
|---|---|--:|--:|--:|--:|
| synthetic, 10,000 files | orbit | 241 | 16.70 | 16.70 | 0 |
| synthetic, 10,000 files | playback | 241 | 16.70 | 16.80 | 0 |
| synthetic, 10,000 files | walk | 241 | 16.70 | 16.70 | 0 |
| synthetic, 10,000 files | pick | 241 | 16.70 | 16.70 | 0 |
| synthetic, 10,000 files | everything | 241 | 16.70 | 16.70 | 0 |
| django/django | orbit | 237 | 16.70 | 16.70 | 1 |
| django/django | playback | 241 | 16.70 | 16.80 | 0 |
| django/django | walk | 241 | 16.70 | 16.80 | 0 |
| django/django | pick | 241 | 16.70 | 16.70 | 0 |
| django/django | everything | 241 | 16.70 | 16.80 | 0 |

## Loading

Decoding runs on the main thread, layout and expansion in a worker. *Longest task* is the longest time the main thread
was blocked while the city was loading. *Texture* is the state texture; *heap* is the page's JavaScript heap afterwards.

| city | files | file KB | decode ms | layout ms | expand ms | until ready ms | longest task ms | texture MB | heap MB |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| synthetic, 1,000 files | 1,000 | 273 | 2.90 | 7.00 | 15.60 | 255.70 | 140.00 | 0.5 | 11.5 |
| synthetic, 5,000 files | 5,000 | 1330 | 3.30 | 5.90 | 30.00 | 131.60 | 0.00 | 2.3 | 21.4 |
| synthetic, 10,000 files | 10,000 | 2656 | 10.30 | 17.00 | 121.50 | 277.10 | 0.00 | 4.6 | 46.0 |
| django/django | 7,429 | 2098 | 14.60 | 13.40 | 52.80 | 186.30 | 0.00 | 3.4 | 35.9 |
| expressjs/express | 675 | 134 | 1.90 | 2.30 | 13.30 | 207.60 | 0.00 | 0.3 | 22.7 |
| pallets/flask | 436 | 121 | 1.30 | 1.80 | 8.80 | 166.70 | 0.00 | 0.2 | 9.7 |
| psf/requests | 364 | 95 | 0.60 | 0.30 | 1.40 | 43.90 | 0.00 | 0.2 | 14.1 |
| sujaljangde22/one-more-loop | 10 | 2 | 0.10 | 0.10 | 0.10 | 73.20 | 0.00 | 0.0 | 10.2 |
| vuejs/core | 862 | 300 | 2.00 | 1.50 | 8.80 | 103.50 | 0.00 | 0.4 | 10.0 |
