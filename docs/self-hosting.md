# Self-hosting

Software Factory by Open Factory AI runs agent processes and workspaces on your
host. Core contains the daemon, desktop/mobile/web clients, CLI, plugin SDK,
encrypted relay, pairing assets and Firebase host-claim rules.

Use your own coding-agent accounts and development tools. The default app has
no billing dependency, telemetry transport, account gate or managed update feed.
Direct daemon connections and trusted device pairing remain available. Protect
your daemon with its existing password configuration.

## Repositories

- Software-Factory-Core: host, clients, relay and SDK.
- Software-Factory-Plugins: Factory/PR workflows and AI CoWorkers.
- Software-Factory-Inspector: Bottleneck Inspector and its local engine.

Keep the repositories as sibling directories with those exact names. Configure
the Factory plugin on the selected host; configure Inspector separately for dev.
The candidate build stages both plugins and the bundled Linear integration.

## Communication

Run the relay code in `packages/relay` on infrastructure you control. Supply your
own deployment account and domain; account identifiers are deployment settings,
not source defaults. The relay carries encrypted client/daemon traffic. A direct
connection needs no relay. Set `OPENKALS_RELAY_ENDPOINT`, `OPENKALS_RELAY_USE_TLS`
and `OPENKALS_APP_BASE_URL` for your own deployment. The source defaults to a
loopback relay/browser endpoint, not the managed Open Factory AI services. See [Architecture](architecture.md).

The optional Hub connector is independent of relay pairing. Its separate service
is outside this source distribution. The app does not enroll a host automatically.

## Updates and accounts

Install internal DMGs manually. To use your own generic Electron update feed,
set `SOFTWARE_FACTORY_UPDATE_URL` when launching the desktop. The feed must use
HTTPS, or HTTP on loopback for development. Download URLs stay on that origin;
account authorization is never forwarded to the feed. No feed is contacted by
default. There is no bundled billing/update service.

Optional Firebase source configuration is described in [Firebase setup](firebase-setup.md).
Its inclusion is separate from the default local authentication path.
