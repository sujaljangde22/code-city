# Pipeline measurements

Measured on 24 December 2026. **Preliminary:** one run each unless stated, on a laptop that was busy with other
work at the time (the load average is given with each run). Repositories are real and came from
github.com, so clone times also depend on the connection.

Apple M5, 10 cores, 16 GB, macOS 27.2. Docker Desktop, engine 29.8.2, Linux 7.0.14, 10 CPUs and 8.3 GB for all containers.
The worker was limited to 2 CPUs and 3 GiB, everything as in `docker-compose.yml`.

## Paste to city

Seconds after the submission, as a browser sees them through the published port, downloads of all
chunks and of the city included.

| repository | files | commits | first event | cloned | skeleton | first district | done | city downloaded | worker peak | load |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| sujaljangde22/one-more-loop | 10 | 2 | 0.18 | 2.85 | 2.87 | 2.89 | 2.93 | 2.94 | 67 MiB | 36 |
| pallets/flask | 436 | 5,566 | 0.07 | 7.88 | 8.75 | 9.00 | 10.17 | 10.18 | 181 MiB | 29 |
| vuejs/core | 861 | 7,386 | 0.04 | 20.32 | 22.38 | 22.71 | 29.45 | 29.46 | 281 MiB | 19 |
| django/django | 7,429 | 35,210 | 0.10 | 86.28 | 104.65 | 105.37 | 163.84 | 163.85 | 744 MiB | 8 |

Most of the wait is the download: 18.8 of 29.4 s for vuejs/core (37.9 MB), 84.4 of 163.8 s for django
(240 MB), by the `job_ended` log lines. Nothing of the city can be shown before the clone is complete,
because the layout needs every file's largest size ever.

The peak is the highest memory of the whole container (`memory.peak`), clone included, since clones are kept in a
`tmpfs`. The load is the one-minute average on 10 cores, read after the run.

```sh
docker compose up --build --detach --wait
# for each repository, with a new worker so that the peak is its own:
docker compose up --detach --force-recreate --wait worker
backend/.venv/bin/python backend/tests/worker/bench_pipeline.py http://127.0.0.1:8080 vuejs/core
docker compose exec -T worker cat /sys/fs/cgroup/memory.peak
docker compose logs --no-log-prefix worker | grep job_ended
uptime
```

`docker stats --no-stream` once a second during vuejs/core showed at most 274.5 MiB in 13 samples; it misses short peaks.

## The same commit again

vuejs/core, submitted five more times: done after 0.88, 0.95, 1.01, 1.13 and 1.57 s. Nothing is cloned.
Nearly all of it is `git ls-remote`, which asks GitHub for the current commit (0.83 to 1.51 s in the log).

```sh
for i in 1 2 3 4 5; do backend/.venv/bin/python backend/tests/worker/bench_pipeline.py http://127.0.0.1:8080 vuejs/core; done
```

## A worker that dies

expressjs/express, worker killed with SIGKILL after about 3 s and started again at once. The second attempt began at
25.1 s and the city was done at 36.8 s; the browser kept its one connection. The wait consists of the lease (15 s after the
last heartbeat), the reaper's interval (5 s), the backoff (about 5 s) and the poll (up to 2 s).

```sh
backend/.venv/bin/python backend/tests/worker/bench_pipeline.py http://127.0.0.1:8080 expressjs/express &
sleep 3; docker kill -s KILL code-city-worker-1; docker start code-city-worker-1; wait
```

With `docker compose stop worker` the job goes back to the queue before the worker exits, without
waiting for the lease and without counting as a failure.

## Claiming under contention

**Synthetic jobs**: 3,000 rows without a repository, in a schema of their own, on the stack's durable database (1 CPU).
Real `JobQueue` code. Every run checks that each job was claimed exactly once.

| claimers | claims/s | claim + progress + end, jobs/s |
|---:|---:|---:|
| 1 | 989 | 352 |
| 4 | 3,126 | 563 |
| 16 | 2,265 | 439 |
| 32 | 1,654 | 410 |

Load average 11 to 13. An earlier run at a load of about 50 gave 719, 3,073, 1,756 and 1,562 claims/s, and 280, 545, 348 and
351 jobs/s.

All claimers are threads of one Python process with 2 CPUs, so this is a lower bound for the database. More than four do not help
in this setup. In the second column, sessions were seen waiting for a lock at `COMMIT`; Postgres takes a global lock there for
transactions that `NOTIFY`, which is a likely cause but was not isolated. An analysis takes seconds, so the queue is
far from being the limit.

```sh
docker compose exec -T worker python - < backend/tests/worker/bench_queue.py
```

## Images

| image | on disk | compressed (`docker save \| gzip`) |
|---|---:|---:|
| code-city-api | 380 MB | 81.7 MB |
| code-city-worker | 523 MB | 115.9 MB |
| code-city-web | 87 MB | 24.1 MB |

```sh
docker images | grep code-city
for i in api worker web; do docker save code-city-$i | gzip | wc -c; done
```

From empty volumes, with the images built, `docker compose up --detach --wait` took about 6 s until every service was healthy.
