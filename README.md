# Code City

**Paste a public GitHub repository and walk through its history as a city at dusk.**

**[Open the live demo](https://code-city-three.vercel.app/)**: six finished cities, nothing to install. To build a city from
another repository, [run it yourself](#run-it).

[![A flight over the city of vuejs/core](docs/images/flyover.webp)](docs/images/flyover.mp4)

Every building is a file. Press play and the city grows from the first commit to the last one.

| in the city | in the repository |
|---|---|
| Height | lines of code now |
| Plot | the largest the file has ever been, so nothing moves when time does |
| District | a folder or package |
| Lit windows | recent commits |
| Glowing lines | their colour is the language |
| Fire | the tenth of the source files with the most bug fixes so far |
| Smoke | a model says a bug fix within six months is more likely than not |
| Amber and blue roads | what the selected file imports, and what imports it |
| Pink tunnels | files that keep changing together with no import between them |

The fourteen shapes of buildings, the trees and the cars mean nothing. They are there for the look.

It parses Python, JavaScript and TypeScript. Files in other languages stand in the city too, without imports or predictions.

| | |
|---|---|
| ![The start page](docs/images/start-page.jpg) | ![A selected file](docs/images/vue-core-file.jpg) |
| The start page, with a live city behind it | A selected file: its size, its fixes, the forecast and what it imports |
| ![vuejs/core in an earlier year](docs/images/vue-core-history.jpg) | ![The legend](docs/images/legend.jpg) |
| Any date is one drag away | The legend says what each mark stands for |
| ![django/django](docs/images/django-skyline.jpg) | ![A street in django](docs/images/django-street.jpg) |
| **django/django**, 7,429 files and 35,210 commits | The same city on foot |

## Run it

Docker is all you need.

```sh
docker compose up --build
```

Open <http://localhost:8080>. Six cities are ready at once: flask, requests, express, vue, django and one-more-loop.
The first build takes about two minutes. Nothing has to be configured; passwords are generated on the first start.

To put it on a server, or to host only the finished cities as a static site, see [docs/DEPLOY.md](docs/DEPLOY.md).

## How it works

```mermaid
flowchart TB
    subgraph browser [Browser]
        direction LR
        ui[Page] --> decode[Decoder and<br/>Web Worker layout] --> gpu[Three.js and GLSL<br/>state in a texture]
    end
    subgraph server [Docker Compose]
        direction LR
        web[Gateway<br/>and nginx] --> api[FastAPI] <--> db[(Postgres<br/>queue, events, cities)] <--> worker[Worker] --> child[Sandboxed child<br/>engine and model]
    end
    browser -->|repository link| server
    server -.->|the city in pieces, as events| browser
    server -->|git clone, through the gateway| github[(github.com)]
```

1. The **worker** clones the repository without checking it out and hands it to a sandboxed child process: no
   secrets, no TCP connections, and hard limits on time and memory.
2. The **engine** picks up to 120 points in history, follows files through renames, and parses each distinct file content once
   with tree-sitter. For django that is 71,533 parses instead of 411,265.
3. The city is **streamed**: first all plots, then district by district, so it rises while it is being analysed. The connection can
   drop and resume.
4. The **renderer** keeps every file's size at every point in history in one texture. Moving through time changes a single number
   on the GPU.

The reasons behind these choices, and what each one costs, are in [ARCHITECTURE.md](ARCHITECTURE.md). The rest is in
[docs/](docs): the [file format](docs/FORMAT.md), the [API](docs/API.md) and [security](docs/SECURITY.md).

## Measurements

Apple M5 with 10 cores and 16 GB, 24 December 2026, nothing else of ours running. Each page says how to repeat them.

**From pasting a link to the finished city**, through the whole stack, with the worker limited to 2 CPUs and 3 GiB. Medians of three
runs. The clone depends on the connection to GitHub. ([details](docs/benchmarks/pipeline.md))

| repository | files | commits | first buildings | finished | of that, cloning |
|---|--:|--:|--:|--:|--:|
| pallets/flask | 436 | 5,566 | 7.5 s | 8.5 s | 5.3 s |
| vuejs/core | 861 | 7,398 | 16.3 s | 20.9 s | 13.2 s |
| django/django | 7,429 | 35,210 | 91 s | 117 s | 80 s |

The same commit again takes 1.2 to 1.4 s for django, because it is stored.

**Drawing**, 1920 x 1080. A frame has to take less than 16.7 ms for 60 frames a second. ([details](docs/benchmarks/renderer.md))

| city | buildings | median frame | 95 % of frames below |
|---|--:|--:|--:|
| django/django | 7,429 | 10.5 to 11.7 ms | 18.2 ms |
| synthetic | 10,000 | 11.6 to 13.8 ms | 18.0 ms |

The ranges cover orbiting, playback, walking, picking and all at once; the last column is the worst of them. In the app itself, where
the processor and the graphics chip work side by side, none of 4,820 frames came late at the display's 60 Hz.

**Analysis alone**, without the clone: flask 1.2 s, vue 4.1 s, django 26 s, with three parser processes. ([details](docs/benchmarks/engine.md))

## Does the bug prediction work?

A little. It was tested on ten repositories it had never seen, at dates later than anything it was trained on, with the rules
[written down first](docs/ML_PROTOCOL.md). The question: of the 20 files it ranks highest, how many get a bug-fix commit in the next 180 days?

| method | files out of 20 |
|---|--:|
| **Gradient boosting** (used here) | **12.2** |
| Files with the most past fixes | 11.7 |
| Files with the most commits | 11.2 |
| Largest files | 11.0 |
| Random files | 3.1 |

- The gain over counting commits is one file in twenty: +0.053 precision, 95 % interval +0.004 to +0.104, better on 7 repositories and
  worse on 3. A stricter test made afterwards (p = 0.096) does not call it significant.
- It is **not** shown to beat a sort by past fixes.
- "Gets a bug fix" is read from commit messages. By an estimate from 150 sampled commits, 84 % of those
  counted as fixes are fixes (95 % interval 70 to 99). An AI model labelled that sample, not people.
- Being touched by a fix is not the same as containing a bug.
- It was tested on larger, busier repositories. For small ones the page calls its own prediction a guess.

The [model card](docs/MODEL_CARD.md) has every repository, baseline and weakness.

## Limitations

- Public GitHub repositories only, up to 512 MiB, 150,000 commits and 20,000 files. Clone and memory limits can be raised.
- History is the main branch in up to 120 steps. Work on side branches is counted when it is merged.
- Imports are resolved by reading the code, not by running it. Dynamic imports are missed.
- Without a graphics card, large cities are slow: about 6 frames a second for django. The page says so.
- Tested in Chrome on macOS and Linux. Phones were only emulated; Safari and Firefox are untested.
- One file built to be slow can use up the time limit of its own analysis. More in [docs/SECURITY.md](docs/SECURITY.md).

## Work on it

Needs [uv](https://docs.astral.sh/uv/), Node 24, Docker, and git. The worker uses git 2.47; 2.39 is too old and fails tests.

```sh
cd backend && uv sync --all-extras --all-groups
uv run ruff check . && uv run mypy && uv run pytest     # database tests need TEST_DATABASE_URL

cd web && npm ci
npm run dev                                             # the page, with the finished cities
npm run lint && npm run typecheck && npm test
npm run e2e                                             # needs the stack from `docker compose up`
npm run bench                                           # rewrites docs/benchmarks/renderer.md
```

| tests | |
|---|--:|
| Backend: engine, model, API, queue, sandbox | 569 |
| Web: decoder, layout, camera, interface | 228 |
| Drawing on a real GPU | 15 |
| Whole stack in a browser, accessibility included | 27 |

```
backend/   engine, API, worker and model (Python)
web/       page and renderer (TypeScript)
docker/    images, database roles, gateway
deploy/    one server with HTTPS, backups and updates; or a static site
docs/      formats, security, model card, measurements
```

All art is generated in code. Font: Hanken Grotesk, under the SIL Open Font License.
