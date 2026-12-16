# A node, the page and a few home blocks in one image: mv-node, the built page, Caddy in front of both
# (./Caddyfile), and a host for each home (./start.sh).
# Build it from the top of the repository: docker build -f deploy/Dockerfile .
# What of the repository goes into the build is listed in /.dockerignore.

FROM rust:1.100.1-slim-trixie AS node
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY apps/node apps/node
COPY apps/bot apps/bot
RUN cargo build --release --locked -p mv-node

FROM node:26-slim AS page
WORKDIR /src
RUN npm install --global pnpm@12.16.1
COPY package.json* pnpm-lock.yaml pnpm-workspace.yaml world.json ./
COPY engine engine
COPY apps/web apps/web
COPY apps/host/package.json apps/host/package.json
# No script of a package is run: the one that has any makes the host's WebRTC, which the page does not use.
RUN pnpm install --frozen-lockfile --ignore-scripts --filter 'mv-web...'
RUN cd apps/web && node node_modules/vite/bin/vite.js build
# Compressed here once: done anew for each request it would be the cheapest way to keep the one core busy.
RUN find apps/web/dist -type f \( -name '*.html' -o -name '*.js' -o -name '*.wasm' \) -exec gzip -k9 {} +

FROM node:26-slim AS homes
WORKDIR /srv/homes
RUN npm install --global pnpm@12.16.1
COPY package.json* pnpm-lock.yaml pnpm-workspace.yaml world.json ./
COPY apps/web/package.json apps/web/package.json
COPY apps/host apps/host
COPY engine engine
RUN pnpm install --frozen-lockfile --prod --filter 'mv-host...'
COPY dev/blocks dev/blocks
# Each is checked here, so that one that fails never gets into an image. The check also puts the engine's WASM
# in its place, which the user the hosts run as may not.
RUN for block in dev/blocks/*/; do node apps/host/bin/mv-host.mjs validate "$block" || exit 1; done

FROM caddy:2.11-alpine AS caddy

FROM debian:trixie-slim
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY --from=node /src/target/release/mv-node /usr/local/bin/mv-node
COPY --from=homes /usr/local/bin/node /usr/local/bin/node
# The one library Node needs that this image does not have.
COPY --from=homes /usr/lib/x86_64-linux-gnu/libatomic.so.1 /usr/lib/x86_64-linux-gnu/libatomic.so.1
COPY --from=homes /srv/homes /srv/homes
COPY --from=page /src/apps/web/dist /srv/page
COPY world.json deploy/Caddyfile deploy/start.sh deploy/home-world.mjs /srv/
# Caddy keeps its state here. It holds nothing worth keeping: certificates are the business of whoever is in front.
ENV XDG_DATA_HOME=/tmp XDG_CONFIG_HOME=/tmp
# Who the hosts run as: nobody's account, which can write nothing but what start.sh gives it.
RUN useradd --system --no-create-home --shell /usr/sbin/nologin home
EXPOSE 8080/tcp 443/udp
CMD ["/bin/bash", "/srv/start.sh"]
