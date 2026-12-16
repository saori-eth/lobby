# A node and the page in one image: mv-node, the built page, and Caddy in front of both (./Caddyfile).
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

FROM caddy:2.11-alpine AS caddy

FROM debian:trixie-slim
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY --from=node /src/target/release/mv-node /usr/local/bin/mv-node
COPY --from=page /src/apps/web/dist /srv/page
COPY world.json deploy/Caddyfile deploy/start.sh /srv/
# Caddy keeps its state here. It holds nothing worth keeping: certificates are the business of whoever is in front.
ENV XDG_DATA_HOME=/tmp XDG_CONFIG_HOME=/tmp
EXPOSE 8080/tcp 443/udp
CMD ["/bin/bash", "/srv/start.sh"]
