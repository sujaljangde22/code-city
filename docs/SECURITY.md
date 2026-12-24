# Security

Code City downloads repositories chosen by strangers and parses them. This page says what we
defend, how, where the code is, and what is not covered.

## What can go wrong

| who | wants to |
|---|---|
| author of a hostile repository | run code on the server, read its secrets, reach its network, or use it up |
| visitor | make git talk to another host, fill the queue or the disk, hold connections open |
| other web page | use a visitor's browser to submit jobs or read answers |
| reader of logs or a database dump | learn who asked for what |

We protect the database and its password, the host, the availability of the service, and
visitors' addresses. City files are public and made from public data.

**Rule for all of it:** repository content is data. It is never checked out, imported, built or run.

## From the browser to the queue

| control | where |
|---|---|
| The address must match one pattern. Owner and name are cut out and a new URL is built from them; nothing else of the input survives. User info, ports, other hosts, lookalikes, control characters, leading dashes, `%` and `..` are refused | [`server/repo.py`](../backend/src/codecity/server/repo.py), 89 hostile inputs in `tests/server/test_repo.py` |
| Submissions are limited per client, and the number of queued jobs overall. Both live in Postgres, so they hold for any number of API processes. A refused submission is not counted, so whoever shares an address waits for one free slot (2 minutes by default) and no longer | [`server/store.py`](../backend/src/codecity/server/store.py) |
| One client cannot keep the worker for itself: each of its recent jobs sets the next one back by 10 minutes against other clients' jobs, 90 at most, so nothing starves. A client's own jobs stay in order | [`server/store.py`](../backend/src/codecity/server/store.py), `tests/worker/test_fairness.py` |
| A client is a keyed hash (HMAC-SHA256) of its address, IPv6 per /64. The address itself is never stored or logged | [`server/clients.py`](../backend/src/codecity/server/clients.py) |
| `X-Forwarded-For` counts only for a configured number of proxies, from the right | same |
| 4 KB per request body. At most 10 event streams per client and 500 per process. A stream ends when its browser leaves. Cities are read from the database in pieces of 256 KB, so slow downloads hold neither memory nor a connection | [`server/middleware.py`](../backend/src/codecity/server/middleware.py), [`server/events.py`](../backend/src/codecity/server/events.py) |
| In front of that, nginx allows an address 30 API requests a second (bursts of 120) and 60 connections | [`docker/web/nginx.conf`](../docker/web/nginx.conf) |
| No cross-origin access unless an exact origin is configured. A submission must be `application/json`, which other pages cannot send without a preflight | [`server/app.py`](../backend/src/codecity/server/app.py) |
| Content Security Policy: everything from our own origin, no inline script, no framing | [`docker/web/page-headers.conf`](../docker/web/page-headers.conf) |

## Git

[`worker/remote.py`](../backend/src/codecity/worker/remote.py) runs the only two commands that use the
network, `ls-remote` and `clone`.

- Argument lists only. There is no shell anywhere, and `--` ends the options.
- `clone --bare --no-tags --single-branch --template=`: no working tree, no hooks, no submodules, no LFS.
- The environment is built from nothing: no system or user configuration, no credentials, no
  prompts, `GIT_ALLOW_PROTOCOL=https`. Redirects are refused. Renamed repositories work all the same: GitHub
  answers git under the old name directly. The city then carries the name that was submitted.
- Size is checked four times a second, and a file size limit catches what grows in between. Time is
  limited. Then the whole process group is killed.

There is no setting that allows another host. Tests clone local repositories by passing another resolver to
the constructor in Python.

## Analysis

The engine runs in a child process, [`worker/child.py`](../backend/src/codecity/worker/child.py).

| control | where |
|---|---|
| Limits on address space, CPU time and file size per process, wall-clock limit for the whole group. What leaves the group is adopted by the worker and killed too | [`worker/sandbox.py`](../backend/src/codecity/worker/sandbox.py), [`worker/process.py`](../backend/src/codecity/worker/process.py) |
| **Landlock**, for the child and for git: only the clone, the system's programs and one empty directory are accessible. No TCP at all for the child; for git only ports 443 and 53. No signals to the worker | [`worker/landlock.py`](../backend/src/codecity/worker/landlock.py) |
| The environment has five harmless variables and not the database URL. The file with that URL is outside what Landlock allows, and the worker's own memory and environment are closed to its children | [`worker/analysis.py`](../backend/src/codecity/worker/analysis.py), [`worker/hardening.py`](../backend/src/codecity/worker/hardening.py) |
| What the child says is treated as hostile: lengths are judged before reading, every message has a type and an order, stages cannot repeat, containers are inspected in bounded memory, and nothing is unpickled | [`worker/protocol.py`](../backend/src/codecity/worker/protocol.py), [`worker/container.py`](../backend/src/codecity/worker/container.py) |
| A crash, a kill for lack of memory, or garbage on the pipe fails that job; the worker goes on | `tests/worker/test_runner.py` |

## Containers

Set in [`docker-compose.yml`](../docker-compose.yml) for every service: fixed non-root user, read-only root
file system, all capabilities dropped, `no-new-privileges`, limits on memory and processes. The one
exception is `secrets`, which runs for a moment as root without capabilities or network.

- Clones live in a `tmpfs` of fixed size, mounted `noexec`. It disappears with the container.
- Only the worker image contains git. No service but `gateway` has a way to the internet. It passes on bytes:
  visitors to the web server, and the worker to GitHub's port 443 and nowhere else
  ([`docker/gateway/nginx.conf`](../docker/gateway/nginx.conf)).
- The database has no published port and shares an internal network with the API, the worker and the
  migration. The web server and the gateway are not on it.
- Three database roles, none a superuser. Only the migration's role owns tables. The API can queue jobs but not
  publish a city; the worker cannot queue jobs or see whose rate limit it deletes
  ([`docker/grants.sql`](../docker/grants.sql), `tests/worker/test_grants.py`).
- Passwords and the hash key are generated on the first start and stored in volumes; each service
  mounts only its own. Nothing secret is in the repository or in an environment variable.
- The published port is bound to `127.0.0.1`.

## Privacy

Emails are used in memory to merge authors and never written. Logs have job ids, durations
and error types, but no addresses, no repository names and no exception texts, which can quote file
contents. nginx logs neither addresses nor paths. Jobs are deleted after 7 days, a client's hash
a day after its limit has recovered.

`GET /api/cities` shows the latest cities to everyone, so the name of a submitted repository is public. Who
submitted it is stored nowhere: a job only has the number of recent jobs of the same client.

## Not covered

- **Kernel bugs.** Containers and Landlock share the host's kernel. Strangers' input on a machine that matters
  deserves gVisor or a virtual machine around the worker.
- **Kernels without Landlock** (before 5.13), and macOS during development: the other limits remain, this
  one is missing. TCP rules need Linux 6.7 and signal rules 6.12. The worker logs `landlock_abi` when it starts;
  0 means none.
- **UDP.** Landlock does not restrict it. A compromised child could send data out in DNS queries, though it
  has nothing secret to send.
- **Where the worker may connect** is enforced by the network only under Compose. Elsewhere git can reach port 443
  of any host, though we only ever give it github.com.
- **A compromised worker** can add, replace and delete cities and end jobs.
- **A file made to be slow.** Tree-sitter needs minutes for some sources of 1 MB, such as 999,000 opening brackets. Such
  a repository costs its own job the whole time limit, and the worker with it for that long.
- **Many addresses.** Limits per client do not stop a botnet, nor somebody with many IPv6 /64 networks. The global queue limit protects the server, and
  honest visitors are then refused too.
- **TLS.** `docker compose up` serves plain HTTP, on localhost only. In public, `deploy/` puts Caddy in front for
  HTTPS and HSTS ([DEPLOY.md](DEPLOY.md)). Behind another proxy, `CODECITY_TRUSTED_PROXY_HOPS` has to match.
- **Misleading content.** File and author names come from the repository. Control characters and marks that change
  the reading direction are replaced and names are cut at 4096 characters, but markup and lookalike letters stay:
  the page has to insert names as text and never as HTML.
- **Disk use.** Finished cities may take 4 GB and the chunks of finished jobs 1 GB (`CODECITY_MAX_CITIES_MIB`,
  `CODECITY_MAX_CHUNKS_MIB`). Beyond that the least recently submitted go first, checked every minute between jobs.
  What is younger than 10 minutes stays, so use can exceed the limit for that long, and Postgres needs some more until
  it has reused the space.
