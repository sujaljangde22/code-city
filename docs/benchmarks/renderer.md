# Renderer benchmarks

Written by `npm run bench` (in `web/`) on 2026-12-24. Do not edit by hand.

- Apple M5, 16 GB, darwin 27.2.0, Chrome 159.0.8154.113
- GPU as reported by the driver: `ANGLE (Apple, ANGLE Metal Renderer: Apple M5, Unspecified Version)`
- 1920 x 1080, one device pixel per CSS pixel, quality tier pinned to "high"
- Load average when it started: 1.9 on 10 cores. Other work on the machine makes every number here worse
- Cities called *synthetic* are generated (`web/bench/synthetic.ts`); the others are real repositories

## What a frame costs

**Frame** is the time from the first line of the frame's JavaScript until the GPU has finished its last pixel, forced by
reading one pixel back. In the app CPU and GPU overlap, so this is an upper bound for what a frame costs. 60 frames a
second need less than 16.67 ms.

A GPU slows its clock down as soon as it has nothing to do. On 24 December 2026 the same view of a synthetic city of 1,000
files took 7.5 ms a frame, but 10 to 19 ms for up to 250 frames after a pause of 150 ms. So frames are drawn back to back
without a pause, each city and each turn starts with uncounted frames until the clock is up, and the scenarios take turns:
4 rounds of 40 frames each. Earlier versions of this page paused before some of the
scenarios. Their numbers were partly the clock's and cannot be compared with these. GPU timer queries are left out for the
same reason: they count time at whatever clock the GPU happens to run. What a visitor sees, with the pauses that a display
brings, is in the next section.

| scenario | what happens |
|---|---|
| orbit | the camera circles the city |
| playback | the camera is still, time runs through all snapshots (shadows are redrawn every frame) |
| walk | running along a street at eye level |
| pick | orbiting while asking for the building under a moving cursor as often as possible |
| everything | orbiting, playback, picking and a selected file with its roads and tunnels |

| city | scenario | frame median ms | frame p95 ms | draw calls | triangles |
|---|---|--:|--:|--:|--:|
| synthetic, 1,000 files | orbit | 7.60 | 7.80 | 263 | 1,254,528 |
| synthetic, 1,000 files | playback | 7.30 | 7.80 | 381 | 1,993,128 |
| synthetic, 1,000 files | walk | 8.20 | 9.10 | 100 | 1,178,760 |
| synthetic, 1,000 files | pick | 7.60 | 7.90 | 280 | 1,416,144 |
| synthetic, 1,000 files | everything | 7.60 | 9.50 | 401 | 2,160,172 |
| synthetic, 5,000 files | orbit | 9.00 | 9.30 | 295 | 2,261,666 |
| synthetic, 5,000 files | playback | 9.40 | 10.60 | 429 | 5,654,190 |
| synthetic, 5,000 files | walk | 9.50 | 9.70 | 87 | 3,196,232 |
| synthetic, 5,000 files | pick | 9.10 | 11.30 | 313 | 2,452,730 |
| synthetic, 5,000 files | everything | 9.70 | 12.30 | 449 | 5,932,066 |
| synthetic, 10,000 files | orbit | 12.10 | 15.80 | 297 | 4,183,498 |
| synthetic, 10,000 files | playback | 13.10 | 18.00 | 432 | 11,043,498 |
| synthetic, 10,000 files | walk | 11.60 | 15.10 | 75 | 4,619,220 |
| synthetic, 10,000 files | pick | 12.90 | 15.80 | 314 | 4,704,634 |
| synthetic, 10,000 files | everything | 13.80 | 17.90 | 451 | 11,583,978 |
| django/django | orbit | 10.50 | 15.00 | 279 | 3,120,504 |
| django/django | playback | 11.10 | 13.70 | 405 | 8,226,410 |
| django/django | walk | 10.90 | 17.40 | 76 | 5,134,432 |
| django/django | pick | 10.50 | 12.80 | 296 | 3,527,148 |
| django/django | everything | 11.70 | 18.20 | 424 | 8,659,562 |
| expressjs/express | orbit | 7.60 | 8.90 | 161 | 902,112 |
| expressjs/express | playback | 7.70 | 9.60 | 228 | 1,360,554 |
| expressjs/express | walk | 7.80 | 8.30 | 59 | 1,080,612 |
| expressjs/express | pick | 7.00 | 7.80 | 172 | 1,024,048 |
| expressjs/express | everything | 7.00 | 8.50 | 242 | 1,533,012 |
| pallets/flask | orbit | 6.90 | 8.00 | 146 | 676,414 |
| pallets/flask | playback | 6.90 | 7.70 | 201 | 940,990 |
| pallets/flask | walk | 7.80 | 9.90 | 55 | 745,684 |
| pallets/flask | pick | 7.90 | 10.40 | 157 | 757,154 |
| pallets/flask | everything | 7.40 | 9.00 | 218 | 1,097,172 |
| psf/requests | orbit | 7.50 | 10.90 | 143 | 505,532 |
| psf/requests | playback | 6.60 | 10.90 | 201 | 797,468 |
| psf/requests | walk | 8.00 | 8.90 | 109 | 1,504,900 |
| psf/requests | pick | 6.10 | 7.10 | 157 | 609,272 |
| psf/requests | everything | 6.40 | 6.80 | 218 | 904,104 |
| sujaljangde22/one-more-loop | orbit | 6.60 | 6.90 | 30 | 294,484 |
| sujaljangde22/one-more-loop | playback | 7.00 | 7.50 | 33 | 326,344 |
| sujaljangde22/one-more-loop | walk | 9.50 | 11.40 | 26 | 457,708 |
| sujaljangde22/one-more-loop | pick | 7.90 | 10.60 | 31 | 329,584 |
| sujaljangde22/one-more-loop | everything | 7.80 | 9.40 | 37 | 364,398 |
| vuejs/core | orbit | 8.60 | 8.90 | 249 | 1,102,126 |
| vuejs/core | playback | 8.00 | 9.30 | 360 | 1,746,634 |
| vuejs/core | walk | 9.00 | 15.70 | 92 | 1,156,496 |
| vuejs/core | pick | 8.70 | 13.80 | 266 | 1,277,392 |
| vuejs/core | everything | 7.90 | 8.50 | 380 | 1,928,748 |

## At the display's rate

The app's own loop, 4 seconds per scenario. *Interval* is the time between two frames on screen; a frame is *late* when it
comes at least half a period after its turn.

| city | scenario | frames | interval median ms | interval p95 ms | late frames |
|---|---|--:|--:|--:|--:|
| synthetic, 1,000 files | orbit | 241 | 16.70 | 16.70 | 0 |
| synthetic, 1,000 files | playback | 241 | 16.70 | 16.70 | 0 |
| synthetic, 1,000 files | walk | 241 | 16.70 | 16.70 | 0 |
| synthetic, 1,000 files | pick | 241 | 16.70 | 16.80 | 0 |
| synthetic, 1,000 files | everything | 241 | 16.70 | 16.80 | 0 |
| vuejs/core | orbit | 241 | 16.70 | 16.80 | 0 |
| vuejs/core | playback | 241 | 16.70 | 16.80 | 0 |
| vuejs/core | walk | 241 | 16.70 | 16.80 | 0 |
| vuejs/core | pick | 241 | 16.70 | 16.70 | 0 |
| vuejs/core | everything | 241 | 16.70 | 16.80 | 0 |
| synthetic, 10,000 files | orbit | 241 | 16.70 | 16.70 | 0 |
| synthetic, 10,000 files | playback | 241 | 16.70 | 16.70 | 0 |
| synthetic, 10,000 files | walk | 241 | 16.70 | 16.70 | 0 |
| synthetic, 10,000 files | pick | 241 | 16.70 | 16.80 | 0 |
| synthetic, 10,000 files | everything | 241 | 16.70 | 16.70 | 0 |
| django/django | orbit | 241 | 16.70 | 16.70 | 0 |
| django/django | playback | 241 | 16.70 | 16.80 | 0 |
| django/django | walk | 241 | 16.70 | 16.70 | 0 |
| django/django | pick | 241 | 16.70 | 16.70 | 0 |
| django/django | everything | 241 | 16.70 | 16.70 | 0 |

## Loading

Decoding runs on the main thread, layout and expansion in a worker. *Longest task* is the longest time the main thread
was blocked while the city was loading. *Texture* is the state texture; *heap* is the page's JavaScript heap afterwards.

| city | files | file KB | decode ms | layout ms | expand ms | until ready ms | longest task ms | texture MB | heap MB |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| synthetic, 1,000 files | 1,000 | 273 | 1.10 | 4.10 | 5.40 | 1648.10 | 56.00 | 0.5 | 10.8 |
| synthetic, 5,000 files | 5,000 | 1330 | 1.40 | 4.40 | 13.60 | 85.40 | 0.00 | 2.3 | 19.8 |
| synthetic, 10,000 files | 10,000 | 2656 | 2.80 | 5.40 | 34.20 | 119.90 | 0.00 | 4.6 | 46.8 |
| django/django | 7,429 | 2098 | 3.60 | 4.90 | 17.00 | 93.60 | 0.00 | 3.4 | 39.5 |
| expressjs/express | 675 | 134 | 0.60 | 1.90 | 2.60 | 60.20 | 0.00 | 0.3 | 27.2 |
| pallets/flask | 436 | 121 | 0.40 | 1.50 | 3.30 | 58.80 | 0.00 | 0.2 | 11.6 |
| psf/requests | 364 | 95 | 0.40 | 0.70 | 0.90 | 55.20 | 0.00 | 0.2 | 11.2 |
| sujaljangde22/one-more-loop | 10 | 2 | 0.00 | 0.40 | 0.10 | 57.00 | 0.00 | 0.0 | 10.9 |
| vuejs/core | 862 | 300 | 0.60 | 1.00 | 2.50 | 63.20 | 0.00 | 0.4 | 10.7 |
