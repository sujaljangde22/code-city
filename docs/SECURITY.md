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
| Submissions are limited per client, and the number of queued jobs overall. Both live in Postgres, so they hold for any number of API processes | [`server/store.py`](../backend/src/codecity/server/store.py) |
| A client is a keyed hash (HMAC-SHA256) of its address, IPv6 per /64. The address itself is never stored or logged | [`server/clients.py`](../backend/src/codecity/server/clients.py) |
| `X-Forwarded-For` counts only for a configured number of proxies, from the right | same |
| 4 KB per request body. At most 10 event streams per client and 500 per process. A stream ends when its browser leaves | [`server/middleware.py`](../backend/src/codecity/server/middleware.py), [`server/events.py`](../backend/src/codecity/server/events.py) |
| In front of that, nginx allows an address 30 API requests a second (bursts of 120) and 60 connections | [`docker/web/nginx.conf`](../docker/web/nginx.conf) |
| No cross-origin access unless an exact origin is configured. A submission must be `application/json`, which other pages cannot send without a preflight | [`server/app.py`](../backend/src/codecity/server/app.py) |
| Content Security Policy: everything from our own origin, no inline script, no framing | [`docker/web/page-headers.conf`](../docker/web/page-headers.conf) |

## Git

[`worker/remote.py`](../backend/src/codecity/worker/remote.py) runs the only two commands that use the
network, `ls-remote` and `clone`.

- Argument lists only. There is no shell anywhere, and `--` ends the options.
- `clone --bare --no-tags --single-branch --template=`: no working tree, no hooks, no submodules, no LFS.
- The environment is built from nothing: no system or user configuration, no credentials, no
  prompts, `GIT_ALLOW_PROTOCOL=https`. Redirects are refused, so a renamed repository has to be submitted
  under its new name.
- Size is checked four times a second, and a file size limit catches what grows in between. Time is
  limited. Then the whole process group is killed.

There is no setting that allows another host. Tests clone local repositories by passing another resolver to
the constructor in Python.

## Analysis

The engine runs in a child process, [`worker/child.py`](../backend/src/codecity/worker/child.py).

| control | where |
|---|---|
| Limits on address space, CPU time and file size per process, wall-clock limit for the whole group | [`worker/sandbox.py`](../backend/src/codecity/worker/sandbox.py), [`worker/process.py`](../backend/src/codecity/worker/process.py) |
| **Landlock**, for the child and for git: only the clone, the system's programs and one empty directory are accessible. No TCP at all for the child; for git only ports 443 and 53. No signals to the worker | [`worker/landlock.py`](../backend/src/codecity/worker/landlock.py) |
| The environment has five harmless variables and not the database URL. The file with that URL is outside what Landlock allows, and the worker's own memory and environment are closed to its children | [`worker/analysis.py`](../backend/src/codecity/worker/analysis.py), [`worker/hardening.py`](../backend/src/codecity/worker/hardening.py) |
| What the child says is treated as hostile: lengths are judged before reading, every message has a type and an order, containers are inspected in bounded memory, and nothing is unpickled | [`worker/protocol.py`](../backend/src/codecity/worker/protocol.py), [`worker/container.py`](../backend/src/codecity/worker/container.py) |
| A crash, a kill for lack of memory, or garbage on the pipe fails that job; the worker goes on | `tests/worker/test_runner.py` |

## Containers

Set in [`docker-compose.yml`](../docker-compose.yml) for every service: fixed non-root user, read-only root
file system, all capabilities dropped, `no-new-privileges`, limits on memory and processes. The one
exception is `secrets`, which runs for a moment as root without capabilities or network.

- Clones live in a `tmpfs` of fixed size, mounted `noexec`. It disappears with the container.
- Only the worker image contains git. The API, the migration and the database have no way to the internet.
- The database has no published port and shares an internal network with the API, the worker and the
  migration. The web server is not on it.
- The services' database role owns its database and is not a superuser.
- Passwords and the hash key are generated on the first start and stored in volumes; each service
  mounts only its own. Nothing secret is in the repository or in an environment variable.
- The published port is bound to `127.0.0.1`.

## Privacy

Emails are used in memory to merge authors and never written. Logs have job ids, durations
and error types, but no addresses, no repository names and no exception texts, which can quote file
contents. nginx logs neither addresses nor paths. Jobs are deleted after 7 days, a client's hash
when its limit has recovered.

## Not covered

- **Kernel bugs.** Containers and Landlock share the host's kernel. Strangers' input on a machine that matters
  deserves gVisor or a virtual machine around the worker.
- **Kernels without Landlock** (before 5.13), and macOS during development: the other limits remain, this
  one is missing. TCP rules need Linux 6.7 and signal rules 6.12. The worker logs `landlock_abi` when it starts;
  0 means none.
- **UDP.** Landlock does not restrict it. A compromised child could send data out in DNS queries, though it
  has nothing secret to send.
- **Where the worker may connect.** Git can reach port 443 of any host. We only ever give it github.com and it
  follows no redirect, but the network does not enforce that; an egress proxy would.
- **The web server's way out.** nginx can open connections to the internet, because a published port needs a
  network that is not internal. It holds no secret and cannot reach the database.
- **A compromised worker** can write any job or city. Its database role is the same as the API's.
- **Many addresses.** Limits per client do not stop a botnet. The global queue limit protects the server, and
  honest visitors are then refused too.
- **TLS.** Compose serves plain HTTP on localhost. In public it needs a TLS proxy in front, HSTS, and
  `CODECITY_TRUSTED_PROXY_HOPS` set to match.
- **Misleading content.** File and author names come from the repository. They are cleaned in progress messages
  but not in city files, so the page has to insert them as text and never as HTML.
- **Disk use of finished cities.** The newest city of every repository is kept for good. Its growth is
  limited only by the submission limits.
