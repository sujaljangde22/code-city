# Deploying Code City

There are two ways to run it in public:

- **[A static site](#a-static-site)** with the preloaded cities. No server, nothing to maintain. New
  repositories cannot be analysed.
- **[The whole service](#the-whole-service)** on one small server, with Docker Compose and Caddy.

The static site is online at <https://code-city-three.vercel.app/>. The whole service has not been deployed yet.
[What was rehearsed](#what-was-rehearsed) says which steps were tried and where.

## A static site

```sh
cd web
npm ci
VITE_STATIC=true VITE_SITE_URL=https://city.example.org/ npm run build
```

`web/dist` is the site. `VITE_STATIC` makes the page say that it is a demo, and it never asks for a server. It also
stores the cities compressed, because many hosts send `.bin` files as they are; the page unpacks them.
`VITE_SITE_URL` is only for link previews, which need an absolute address.

What the host has to do is written down in [`deploy/static/nginx.conf`](../deploy/static/nginx.conf), which also
works as it is:

- **Cache** `/assets/` for good, because the names contain a hash. Browsers must ask again for everything else.
- **Compress** scripts, styles and JSON.
- **Send the security headers** from [`docker/web/page-headers.conf`](../docker/web/page-headers.conf).
- **No fallback to `index.html`** is needed. All state is behind the `#` in the address.

For Vercel, [`vercel.json`](../vercel.json) says all of this, the build included: import the repository and change no
setting. Every push to `main` then updates the site; other branches are not published.

For Netlify and Cloudflare Pages, copy [`deploy/static/_headers`](../deploy/static/_headers) into `web/dist` before
the upload.

To check a site that is being served, run `E2E_STATIC_URL=https://city.example.org/ npm run e2e -- static` in `web/`.

To go back, publish the previous `web/dist` again.

## The whole service

### The server

| | |
|---|---|
| Memory | 4 GB, plus 1 GB or more of swap |
| Processor | 2 cores, x86-64 or ARM. A third would shorten analyses |
| Disk | 40 GB: see [Disk](#disk) |
| System | Linux 6.12 or newer, for every rule of the [sandbox](SECURITY.md), with a current Docker Engine and Compose |
| Network | Ports 80 and 443 open to the world, 22 to you, nothing else |

One job runs at a time. In the rehearsal on 2 cores, `pallets/click` took 12 s, `vuejs/core` 59 s and
`django/django`, one of the largest that fit the limits, 4 min 46 s with a peak of 748 MiB in the worker.

Costs are one server of that size and a domain name. Traffic is small: compressed, the page with the
3D view is about 220 KiB plus fonts, and the largest preloaded city 640 KiB. Prices change, so none are given here.

### First start

1. Point a DNS **A** record at the server. Do not add an AAAA record: Docker would hand on all IPv6
   visitors under one address, and they would share one limit.
2. Get the code and the settings. Set `CODECITY_SITE` in `.env` to your name.

   ```sh
   git clone <address of this repository> /srv/code-city
   cd /srv/code-city
   cp deploy/env.example .env
   ```

3. Start it. Caddy gets a certificate as soon as the name points here.

   ```sh
   docker compose up --build --detach --wait
   ```

4. Restrict what containers can reach. Rules are lost at a reboot, so run this at every boot as well, after
   Docker has started: from a systemd unit with `After=docker.service`.

   ```sh
   sudo deploy/egress.sh
   ```

5. Back up every night, from root's crontab. The script keeps the newest 14.

   ```
   17 3 * * *  /srv/code-city/deploy/backup.sh /var/backups/code-city
   ```

   Copy the files to another machine too. They contain cities and jobs, but no addresses and no secrets.

`.env` names both compose files, so every plain `docker compose` command means the public server.

### Update

```sh
git pull --ff-only
deploy/update.sh /var/backups/code-city
```

This makes a backup, builds beside the running service and then replaces it. A job that is running goes back to
the queue and starts again on the new worker. Visitors may see an error for about a second.

### Going back

```sh
git checkout <previous commit>
for i in api worker web; do docker image tag "code-city-$i:previous" "code-city-$i:latest"; done
docker compose up --detach --wait --no-build
```

If the update changed the database, the old version refuses to start on it, and `docker compose logs migrate` says
"the database has migrations this build does not know". Then also restore the backup that the update made:

```sh
deploy/restore.sh /var/backups/code-city/codecity-<time>.dump
```

Cities finished since that backup are lost, and are built again when somebody asks for them. Do the checkout
first: the scripts and the database rights have to match the images.

### Restore

`deploy/restore.sh FILE` loads the backup beside the running database and swaps them only when it is complete, so
a damaged file changes nothing. The service is away for a few seconds. The database that was replaced stays as
`codecity_replaced` until the next restore.

On a new server, do the first start and then restore. Passwords are not in the backup and do not need to be:
every server makes its own.

### Watching it

- `docker compose ps` shows the health of every service, `https://<name>/healthz` answers `{"status":"ok"}`.
- `docker compose logs --since 1h worker`. Logs hold no visitors' addresses and no repository names, and are
  rotated at 3 × 10 MB per service.
- The size of the database:
  `docker compose exec db psql -U postgres codecity -c "SELECT pg_size_pretty(pg_database_size('codecity'))"`

### Disk

| | up to |
|---|---|
| Images | 1.6 GB now, twice that with the `previous` ones, and the build cache |
| Finished cities and streamed chunks | 1.5 GB, from `CODECITY_MAX_CITIES_MIB` and `CODECITY_MAX_CHUNKS_MIB` in `.env` |
| What Postgres adds: deleted rows, indexes, its log | about as much again, plus 1 GB |
| `codecity_replaced`, after a restore | 1 GB |
| 14 backups | 14 GB, once the cache of cities is full |

These are the limits, added up and not measured; in the rehearsal seven cities took 1 MB. When the room for cities is
used up, those that nobody asked for the longest go first. `docker builder prune` empties the build cache.

### Checklist before you tell anybody

- [ ] `curl -I https://<name>/` shows `strict-transport-security` and `content-security-policy`.
- [ ] `http://<name>/` redirects to `https://`.
- [ ] From another machine, only 22, 80 and 443 answer. Docker publishes ports past `ufw`, so test it from
      outside or use the provider's firewall.
- [ ] `docker compose logs worker | grep landlock_abi` shows 6 or more.
- [ ] `sudo iptables -S DOCKER-USER` shows the rule for `codecity0`, also after a reboot.
- [ ] `docker compose exec worker python -c "import socket; socket.create_connection(('example.com', 443), 5)"` fails.
- [ ] More than `CODECITY_SUBMIT_BURST` submissions in a row are refused for you, and not for somebody on another network.
- [ ] A backup has been restored once.
- [ ] SSH takes keys only, and the system installs security updates by itself.
- [ ] Nothing else that matters runs on this machine. It parses strangers' files; see [Not covered](SECURITY.md#not-covered).

## What was rehearsed

On 24 December 2026, in a Docker host of its own with 4 GB and 2 cores (ARM, Linux 7.0), with the files in this
repository and `CODECITY_SITE=localhost`, for which Caddy makes its own certificate: the first start from
nothing (2 min 41 s including downloads), the limits per visitor with two addresses and forged headers, three
real repositories, the firewall rules, an update with a job running, backup, a damaged and a good restore, and
going back across a migration. Later the same day the finished version was started once more on Docker Desktop,
with a backup and a restore. The static build was tested on `deploy/static/nginx.conf`,
and once more from a clean copy with the commands of `vercel.json`, on a small local server that follows its rules.
Then it went to Vercel, where the same test passed, all six cities opened without an error, and the headers and the
caching were as `vercel.json` says.

Not tried: a real certificate for the whole service, a server at a provider, an x86-64 machine, starting the rules at
boot, `_headers` on Netlify or Cloudflare Pages.
