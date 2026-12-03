# syntax=docker/dockerfile:1

ARG NODE_IMAGE=node:22-bookworm-slim
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS source-pack

ARG OPENKALS_VERSION

ENV ONNXRUNTIME_NODE_INSTALL=skip

WORKDIR /tmp/openkals-src
COPY . .

RUN set -eux; \
    if [ -n "${OPENKALS_VERSION:-}" ]; then \
      test "$(node -p "require('./package.json').version")" = "${OPENKALS_VERSION}"; \
    fi; \
    node -e 'const fs=require("node:fs"); const pkg=JSON.parse(fs.readFileSync("package.json","utf8")); delete pkg.scripts.prepare; fs.writeFileSync("package.json", `${JSON.stringify(pkg)}\n`);'; \
    npm ci

RUN set -eux; \
    mkdir -p /tmp/openkals-packs; \
    npm pack --workspace=@openkals/highlight --pack-destination /tmp/openkals-packs; \
    npm pack --workspace=@openkals/relay --pack-destination /tmp/openkals-packs; \
    npm pack --workspace=@openkals/protocol --pack-destination /tmp/openkals-packs; \
    npm pack --workspace=@openkals/client --pack-destination /tmp/openkals-packs; \
    npm pack --workspace=@openkals/plugin --pack-destination /tmp/openkals-packs; \
    npm pack --workspace=@openkals/server --pack-destination /tmp/openkals-packs; \
    npm pack --workspace=@openkals/cli --pack-destination /tmp/openkals-packs

FROM ${NODE_IMAGE}

ENV HOME=/home/openkals \
    OPENKALS_HOME=/home/openkals/.openkals \
    OPENKALS_LISTEN=0.0.0.0:6767 \
    OPENKALS_WEB_UI_ENABLED=true \
    OPENKALS_LOG_FORMAT=json \
    OPENKALS_LOG_LEVEL=info \
    CLAUDE_CONFIG_DIR=/home/openkals/.claude \
    CODEX_HOME=/home/openkals/.codex \
    XDG_CONFIG_HOME=/home/openkals/.config \
    XDG_DATA_HOME=/home/openkals/.local/share \
    XDG_STATE_HOME=/home/openkals/.local/state \
    XDG_CACHE_HOME=/home/openkals/.cache \
    ONNXRUNTIME_NODE_INSTALL=skip

RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      bash \
      ca-certificates \
      curl \
      git \
      gosu \
      lbzip2 \
      openssh-client \
      procps \
      tini; \
    rm -rf /var/lib/apt/lists/*

COPY --from=source-pack /tmp/openkals-packs /tmp/openkals-packs
RUN set -eux; \
	npm install -g /tmp/openkals-packs/*.tgz; \
    rm -rf /tmp/openkals-packs; \
    npm cache clean --force; \
    server_entry="$(npm root -g)/@openkals/server/dist/scripts/supervisor-entrypoint.js"; \
    test -f "$server_entry"; \
    printf '%s\n' "$server_entry" > /etc/openkals-server-entry; \
    node --check "$server_entry"

RUN set -eux; \
    existing_group="$(getent group 1000 | cut -d: -f1 || true)"; \
    if [ -n "$existing_group" ] && [ "$existing_group" != "openkals" ]; then \
      groupmod --new-name openkals "$existing_group"; \
    elif [ -z "$existing_group" ]; then \
      groupadd --gid 1000 openkals; \
    fi; \
    existing_user="$(getent passwd 1000 | cut -d: -f1 || true)"; \
    if [ -n "$existing_user" ] && [ "$existing_user" != "openkals" ]; then \
      usermod --login openkals --gid openkals --home /home/openkals --shell /bin/bash "$existing_user"; \
    elif [ -z "$existing_user" ]; then \
      useradd --uid 1000 --gid openkals --create-home --home-dir /home/openkals --shell /bin/bash openkals; \
    fi; \
    mkdir -p \
      /workspace \
      "$OPENKALS_HOME" \
      "$CLAUDE_CONFIG_DIR" \
      "$CODEX_HOME" \
      "$XDG_CONFIG_HOME" \
      "$XDG_DATA_HOME" \
      "$XDG_STATE_HOME" \
      "$XDG_CACHE_HOME"; \
    chown -R openkals:openkals /home/openkals /workspace

COPY docker/base/rootfs/ /
RUN chmod +x /usr/local/bin/openkals-docker-entrypoint

WORKDIR /workspace

EXPOSE 6767
VOLUME ["/home/openkals"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "const listen=process.env.OPENKALS_LISTEN||'0.0.0.0:6767'; const m=listen.match(/:(\\d+)$/); const port=m?Number(m[1]):6767; require('http').get({hostname:'127.0.0.1',port,path:'/api/health'},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/openkals-docker-entrypoint"]
