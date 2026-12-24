#!/bin/sh
# Checks everything about running the service that can be checked without running it.
set -eu
cd "$(dirname "$0")/.."

echo "shell scripts"
for script in deploy/*.sh docker/*.sh docker/db/*.sh scripts/*.sh; do sh -n "$script"; done

echo "compose files"
docker compose --env-file /dev/null config --quiet
docker compose --env-file deploy/env.example config --quiet

echo "nothing but the gateway, or Caddy in public, is on a network with a way out or has a port"
outside() { # prints the services with a published port or on a network that is not internal
    docker compose --env-file "$1" config --format json | node -e '
        const { services, networks } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
        const open = Object.keys(networks).filter((name) => !networks[name].internal);
        console.log(Object.entries(services)
            .filter(([, s]) => s.ports?.length || Object.keys(s.networks ?? {}).some((name) => open.includes(name)))
            .map(([name]) => name).sort().join(" "));'
}
[ "$(outside /dev/null)" = "gateway" ]
[ "$(outside deploy/env.example)" = "caddy gateway" ]

echo "nginx and Caddy"
nginx() { # config file
    docker run --rm --network none --add-host api:127.0.0.1 --tmpfs /tmp \
        --volume "$PWD/$1:/etc/nginx/nginx.conf:ro" \
        --volume "$PWD/docker/web/page-headers.conf:/etc/nginx/page-headers.conf:ro" \
        --entrypoint nginx nginxinc/nginx-unprivileged:1.29-alpine -t -q
}
for config in docker/web/nginx.conf docker/gateway/nginx.conf deploy/static/nginx.conf; do nginx "$config"; done
docker run --rm --network none --env CODECITY_SITE=city.example.org \
    --volume "$PWD/deploy/Caddyfile:/etc/caddy/Caddyfile:ro" \
    caddy:2.11-alpine caddy validate --config /etc/caddy/Caddyfile > /dev/null 2>&1

echo "the static hosts send the same headers as the server"
want=$(sed -n 's/^add_header \([A-Za-z-]*\) "\(.*\)" always;$/\1: \2/p' docker/web/page-headers.conf)
have=$(sed -n '/^\/\*$/,/^$/s/^  \([A-Za-z-]*: .*\)$/\1/p' deploy/static/_headers | grep -v '^Cache-Control')
[ "$want" = "$have" ]
have=$(node -e '
    const { headers } = JSON.parse(require("node:fs").readFileSync("vercel.json", "utf8"));
    for (const { key, value } of headers.find(({ source }) => source === "/(.*)").headers) console.log(`${key}: ${value}`);')
[ "$want" = "$have" ]
echo "ok"
