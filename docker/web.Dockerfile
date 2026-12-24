# syntax=docker/dockerfile:1

FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY web/ ./
# The public address, for link previews. Empty on a private machine, which nobody links to.
ARG VITE_SITE_URL=
RUN VITE_SITE_URL="$VITE_SITE_URL" npm run build

FROM nginxinc/nginx-unprivileged:1.29-alpine
COPY docker/web/nginx.conf docker/web/page-headers.conf /etc/nginx/
COPY --from=build /web/dist /usr/share/nginx/html
# Speaks the PROXY protocol: see docker/web/nginx.conf.
EXPOSE 8080
# Skips the image's start script, which edits its configuration and cannot on a read-only disk.
ENTRYPOINT ["nginx", "-g", "daemon off;"]
