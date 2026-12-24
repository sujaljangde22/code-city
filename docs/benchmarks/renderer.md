# Renderer benchmarks

Written by `npm run bench` (in `web/`) on 2026-12-24. Do not edit by hand.

- Apple M5, 16 GB, darwin 27.2.0, Chrome 159.0.8154.113
- GPU as reported by the driver: `ANGLE (Apple, ANGLE Metal Renderer: Apple M5, Unspecified Version)`
- 1920 x 1080, one device pixel per CSS pixel, quality tier pinned to "high"
- 60 frames per scenario after a warm-up, one after the other, without waiting for the display
- Load average when it started: 1.9 on 10 cores. Other work on the machine makes every number here worse
- Cities called *synthetic* are generated (`web/bench/synthetic.ts`); the others are real repositories

**Frame** is the time from the first line of the frame's JavaScript until the GPU has finished its last pixel, forced by
reading one pixel back. In the app CPU and GPU overlap, so this is an upper bound for what a frame costs. 60 frames a
second need less than 16.67 ms. **GPU** is `EXT_disjoint_timer_query_webgl2` around all passes. It reports more than the whole frame took, probably by adding up work that overlaps, so use it to compare rows and not as a duration.

| scenario | what happens |
|---|---|
| orbit | the camera circles the city |
| playback | the camera is still, time runs through all snapshots (shadows are redrawn every frame) |
| walk | running along a street at eye level |
| pick | orbiting while asking for the building under a moving cursor as often as possible |
| everything | orbiting, playback, picking and a selected file with its roads and tunnels |

| city | scenario | frame median ms | frame p95 ms | GPU median ms | GPU p95 ms | draw calls | triangles |
|---|---|--:|--:|--:|--:|--:|--:|
| synthetic, 1,000 files | orbit | 12.50 | 18.50 | 19.47 | 29.26 | 27 | 215,165 |
| synthetic, 1,000 files | playback | 12.80 | 18.10 | 18.42 | 27.97 | 28 | 275,165 |
| synthetic, 1,000 files | walk | 16.40 | 19.90 | 20.23 | 29.86 | 28 | 275,165 |
| synthetic, 1,000 files | pick | 11.90 | 19.00 | 14.21 | 28.77 | 28 | 275,165 |
| synthetic, 1,000 files | everything | 10.20 | 14.50 | 13.99 | 22.77 | 31 | 338,649 |
| synthetic, 5,000 files | orbit | 13.50 | 22.90 | 16.46 | 31.53 | 27 | 1,046,955 |
| synthetic, 5,000 files | playback | 17.20 | 19.40 | 23.47 | 25.91 | 28 | 1,346,955 |
| synthetic, 5,000 files | walk | 18.10 | 19.40 | 24.91 | 27.46 | 28 | 1,346,955 |
| synthetic, 5,000 files | pick | 17.80 | 20.20 | 23.22 | 27.51 | 28 | 1,346,955 |
| synthetic, 5,000 files | everything | 9.20 | 20.50 | 10.35 | 30.34 | 31 | 1,659,539 |
| synthetic, 10,000 files | orbit | 11.50 | 22.20 | 13.20 | 29.93 | 27 | 2,003,635 |
| synthetic, 10,000 files | playback | 18.10 | 19.30 | 23.09 | 25.35 | 28 | 2,603,635 |
| synthetic, 10,000 files | walk | 18.00 | 20.30 | 23.33 | 25.88 | 28 | 2,603,635 |
| synthetic, 10,000 files | pick | 18.30 | 19.70 | 23.50 | 25.67 | 28 | 2,603,635 |
| synthetic, 10,000 files | everything | 10.70 | 20.70 | 12.08 | 28.25 | 31 | 3,222,855 |
| django/django | orbit | 12.80 | 23.50 | 13.69 | 32.00 | 25 | 1,402,067 |
| django/django | playback | 17.90 | 19.80 | 23.49 | 26.30 | 26 | 1,847,807 |
| django/django | walk | 18.20 | 21.00 | 23.91 | 26.90 | 26 | 1,847,807 |
| django/django | pick | 18.20 | 19.80 | 23.77 | 26.95 | 26 | 1,847,807 |
| django/django | everything | 10.00 | 20.70 | 10.38 | 28.13 | 29 | 2,320,055 |
| expressjs/express | orbit | 5.60 | 12.20 | 8.38 | 21.49 | 25 | 129,085 |
| expressjs/express | playback | 6.40 | 10.50 | 10.01 | 14.06 | 26 | 169,585 |
| expressjs/express | walk | 5.40 | 7.30 | 8.67 | 12.32 | 26 | 169,585 |
| expressjs/express | pick | 6.10 | 12.20 | 9.58 | 18.92 | 26 | 169,585 |
| expressjs/express | everything | 5.70 | 12.60 | 8.34 | 22.16 | 29 | 213,701 |
| pallets/flask | orbit | 5.10 | 12.40 | 7.48 | 20.10 | 25 | 84,987 |
| pallets/flask | playback | 5.70 | 11.50 | 9.11 | 18.72 | 26 | 111,147 |
| pallets/flask | walk | 5.30 | 6.60 | 8.58 | 10.79 | 26 | 111,147 |
| pallets/flask | pick | 6.10 | 11.50 | 9.71 | 20.03 | 26 | 111,147 |
| pallets/flask | everything | 6.30 | 11.10 | 9.32 | 18.64 | 29 | 140,103 |
| psf/requests | orbit | 6.00 | 11.50 | 8.04 | 17.11 | 25 | 70,763 |
| psf/requests | playback | 6.80 | 11.90 | 10.90 | 19.16 | 26 | 92,603 |
| psf/requests | walk | 6.00 | 7.80 | 9.82 | 13.20 | 26 | 92,603 |
| psf/requests | pick | 6.40 | 11.80 | 9.92 | 20.41 | 26 | 92,603 |
| psf/requests | everything | 6.50 | 9.90 | 8.71 | 17.24 | 29 | 115,463 |
| sujaljangde22/one-more-loop | orbit | 4.30 | 8.20 | 6.79 | 13.65 | 22 | 4,139 |
| sujaljangde22/one-more-loop | playback | 6.30 | 10.40 | 10.26 | 17.52 | 23 | 4,739 |
| sujaljangde22/one-more-loop | walk | 5.90 | 9.40 | 9.77 | 14.67 | 23 | 4,739 |
| sujaljangde22/one-more-loop | pick | 5.70 | 9.40 | 9.30 | 16.48 | 23 | 4,739 |
| sujaljangde22/one-more-loop | everything | 4.30 | 9.50 | 5.95 | 16.51 | 26 | 5,479 |
| vuejs/core | orbit | 7.70 | 11.50 | 9.31 | 16.58 | 25 | 171,729 |
| vuejs/core | playback | 5.90 | 12.70 | 9.24 | 19.15 | 26 | 223,449 |
| vuejs/core | walk | 5.50 | 6.20 | 8.79 | 9.93 | 26 | 223,449 |
| vuejs/core | pick | 6.30 | 10.90 | 8.42 | 18.14 | 26 | 223,449 |
| vuejs/core | everything | 6.10 | 12.30 | 8.74 | 18.41 | 29 | 282,017 |

## Loading

Decoding runs on the main thread, layout and expansion in a worker. *Longest task* is the longest time the main thread
was blocked while the city was loading. *Texture* is the state texture; *heap* is the page's JavaScript heap afterwards.

| city | files | file KB | decode ms | layout ms | expand ms | until ready ms | longest task ms | texture MB | heap MB |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| synthetic, 1,000 files | 1,000 | 263 | 0.90 | 1.90 | 5.20 | 236.50 | 0.00 | 0.5 | 9.8 |
| synthetic, 5,000 files | 5,000 | 1296 | 2.00 | 3.80 | 21.40 | 74.00 | 0.00 | 2.3 | 15.1 |
| synthetic, 10,000 files | 10,000 | 2596 | 2.60 | 2.50 | 28.90 | 85.20 | 0.00 | 4.6 | 23.6 |
| django/django | 7,429 | 2069 | 3.20 | 2.20 | 15.70 | 61.90 | 0.00 | 3.4 | 23.1 |
| expressjs/express | 675 | 131 | 0.60 | 0.20 | 2.20 | 33.00 | 0.00 | 0.3 | 16.5 |
| pallets/flask | 436 | 119 | 0.30 | 0.30 | 0.70 | 31.20 | 0.00 | 0.2 | 8.2 |
| psf/requests | 364 | 93 | 0.20 | 0.20 | 1.90 | 31.40 | 0.00 | 0.2 | 9.8 |
| sujaljangde22/one-more-loop | 10 | 2 | 0.00 | 0.10 | 0.00 | 25.30 | 0.00 | 0.0 | 9.5 |
| vuejs/core | 862 | 297 | 0.70 | 0.30 | 2.80 | 34.30 | 0.00 | 0.4 | 8.1 |
