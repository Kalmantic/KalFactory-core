---
title: Docker
description: Run the openKals daemon and bundled web UI with the official Docker image.
nav: Docker
order: 6
category: Getting started
---

# Docker

The official openKals Docker image runs the daemon and serves the bundled browser UI from the same HTTP origin. It is meant for servers, dev boxes, NAS devices, homelab hosts, and other places where you want openKals running without the desktop app.

Docker images follow the stable openKals release cadence. `ghcr.io/openkals/openkals:latest` points at the latest stable release, not an arbitrary `main` build.

```bash
docker run -d --name openkals \
  -p 6767:6767 \
  -e OPENKALS_PASSWORD=change-me \
  -v "$PWD/openkals-home:/home/openkals" \
  -v "$PWD:/workspace" \
  ghcr.io/openkals/openkals:latest
```

Then open:

```text
http://localhost:6767
```

If you set `OPENKALS_PASSWORD`, use that same password when adding the direct daemon connection in the web UI, mobile app, or CLI.

## What the image includes

The image:

- installs the openKals daemon and CLI
- serves the bundled web UI
- listens on `0.0.0.0:6767` inside the container
- stores daemon state under `/home/openkals/.openkals`
- runs the daemon and launched agents as the non-root `openkals` user

The image does not bundle agent CLIs such as Claude Code, Codex, OpenCode, Copilot, or Pi. Add the agents you use with a small child image.

## Docker Compose

```yaml
services:
  openkals:
    image: ghcr.io/openkals/openkals:latest
    container_name: openkals
    restart: unless-stopped
    ports:
      - "6767:6767"
    environment:
      OPENKALS_PASSWORD: "change-me"
      # OPENKALS_HOSTNAMES: "openkals.example.com,.lan"
    volumes:
      - ./openkals-home:/home/openkals
      - ./workspace:/workspace
```

Start it:

```bash
docker compose up -d
```

## Install agent CLIs

Create a child image for the providers you want available:

```Dockerfile
FROM ghcr.io/openkals/openkals:latest

USER root
RUN npm install -g @openai/codex @anthropic-ai/claude-code opencode-ai
```

Build it:

```bash
docker build -t openkals-with-agents .
```

Then use `image: openkals-with-agents` in Compose.

Leave the child image user as root. The base entrypoint uses root only for first-run mounted-volume setup, then drops the daemon and launched agents to the non-root `openkals` user.

You can authenticate agents either by passing provider environment variables or by running the provider login flow inside the container:

```bash
docker exec -it --user openkals openkals codex
docker exec -it --user openkals openkals claude
```

Agent credentials persist in `/home/openkals`.

## Volumes

Mount two paths for most deployments:

| Mount            | Purpose                                                                      |
| ---------------- | ---------------------------------------------------------------------------- |
| `/home/openkals` | openKals state plus agent config and credentials such as `.codex`, `.claude` |
| `/workspace`     | Code that openKals and launched agents can read and write                    |

On Linux, the built-in `openkals` user is uid/gid `1000:1000`. Make mounted directories writable by that user, or run the container with Docker's `--user` / Compose `user:` option.

## Reverse proxy

Forward normal HTTP traffic and WebSocket upgrades to the container.

Caddy:

```caddy
openkals.example.com {
  reverse_proxy 127.0.0.1:6767
}
```

Nginx:

```nginx
server {
    listen 443 ssl;
    server_name openkals.example.com;

    location / {
        proxy_pass http://127.0.0.1:6767;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

If you reach openKals by DNS name, allow that host:

```yaml
environment:
  OPENKALS_HOSTNAMES: "openkals.example.com,.lan"
```

IPs and `localhost` are allowed by default.

## Security

Set `OPENKALS_PASSWORD` for any published port or network-reachable deployment. Use HTTPS at your reverse proxy for browser access outside localhost.

The static web UI is public on the daemon origin. The daemon API and WebSocket are protected by password auth when configured.

Agents can access whatever you mount into `/workspace` and whatever credentials you place in `/home/openkals`. Keep those mounts scoped to what the agents should be able to use.

See [Security](/docs/security) for the full daemon trust model.

## Troubleshooting

- **The UI loads but cannot connect:** if `OPENKALS_PASSWORD` is set, add a direct connection with the same password.
- **403 Host not allowed:** set `OPENKALS_HOSTNAMES` to the DNS names you use.
- **Provider not available:** install that agent CLI in a child image or make sure the binary is on `PATH`.
- **Permission errors in `/workspace`:** make the mounted directory writable by uid/gid `1000:1000`, or run the container as the host uid/gid.
- **Logs:** run `docker logs openkals`, or inspect `/home/openkals/.openkals/daemon.log` inside the container.
