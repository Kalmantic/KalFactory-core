# Multiplayer

Several people can reach one host: the owner at the Mac, the owner on a phone, a teammate who was sent a pairing link. The pairing offer still decides who can connect at all. A verified Google account decides who someone is.

Identity, People, persistent message authorship and host-wide steering policy are built. Native sign-in, live viewer/steerer presence and the real-account/device matrix remain open.

## Identity

### Owner

The packaged desktop is signed in with Google. It tells its own daemon the owner's Firebase uid and email with `daemon.owner.set`, and sends `null` on sign-out. The daemon stores it in `$OPENKALS_HOME/people.json`.

The desktop sends the owner whenever the account service reports a definite transition (`onSessionChanged` in `packages/desktop/src/account/firebase-account-service.ts`): signed in, switched, signed out, refresh token revoked, or no stored credential at start. A refresh that fails on the network is not a transition, so a network blip never clears the owner. The desktop re-sends the owner when it starts the daemon or finds it already running (`packages/desktop/src/account/daemon-owner-sync.ts`).

A daemon without a desktop owner (CLI, Docker) has no owner. Every trusted session can still steer, as before.

### The desktop's local session

Only the desktop's own local session may set the owner. The daemon recognises it as all of:

- the daemon is desktop-managed (`OPENKALS_DESKTOP_MANAGED=1`);
- a direct connection over loopback or the local socket, not the relay;
- no browser `Origin` header;
- no proxy forwarding headers (`Forwarded`, `X-Forwarded-For`, `X-Real-IP`), because a reverse proxy on loopback makes a remote client look local;
- not a plugin session (plugin sockets also look like the local socket).

The desktop main process sends the owner over a short-lived connection with Node's `ws`, which sends no `Origin`. The Electron renderer does send one, so it is not this session; it proves who it is by presenting a token like any other client.

Anything on this computer that can open the daemon's loopback port or socket already controls the daemon, so this rule does not widen anyone's authority.

### People

After `hello`, a client with a Firebase session sends `daemon.identity.present.request { idToken }`. The daemon verifies the token (`packages/server/src/server/identity/firebase-id-token.ts`): RS256 over Google's securetoken keys, fetched from `https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com` and cached for the response's `Cache-Control` max-age; `aud` is the project id; `iss` is `https://securetoken.google.com/<projectId>`; `exp` is in the future; `iat` and `auth_time` are not in the future (60 s skew); `sub` is the uid. It binds `{ uid, email, emailVerified }` to the session. Re-presenting replaces the binding. A client re-presents before its token expires.

Ownership is keyed by uid. A matching email never makes someone the owner.

The app presents from `packages/app/src/account/identity-presenter.ts`, mounted per host client in `host-runtime.ts`. It presents after every connect, again five minutes before the token's `exp`, and when the desktop or browser account changes; it asks only hosts with `features.multiplayer` and stops on `unsupported` until the next connect. Tokens come from `identity-token-source.ts`:

- The desktop renderer asks its main process (`get_account_identity_token`), which refreshes the token each time. The refresh token never leaves the main process.
- A browser uses its web session. `WebAccountService.authorization()` refreshes a cached token that expires within five minutes, because a stale one fails at the daemon.
- Native iOS and Android have no Google sign-in yet, so they present nothing and show as "Unverified device".

A definite sign-out sends `daemon.identity.present.request { idToken: null }` to hosts with `features.agentMessageAuthors`. Token refresh failures retain the binding and retry; they do not mean signed out. The daemon rejects late verification replies after a newer presentation, sign-out or socket detach. Browser restore also preserves a newer sign-out.

The People binding lasts for the session. Authorship and steering check token expiry at submission. An expired identity cannot borrow its earlier account approval or owner authority; the app asks the person to sign in again.

A matching `clientId` cannot recover that binding. The private handshake token
described in [architecture.md](architecture.md#websocket-protocol) proves session
resumption. A client without it starts unverified, even while another socket with
the same id is connected. Remove and block invalidates the retained session and
its token. A cold daemon requires identity presentation again.

### Firebase project id

The daemon reads the project id from `OPENKALS_FIREBASE_PROJECT_ID`. Official desktop builds start the daemon with it set to the account project (`openFactoryFirebasePublicConfiguration.projectId` in `packages/desktop/src/account/firebase-public-configuration.ts`, the same value the web app uses in `packages/app/src/account/firebase-public-configuration.ts`). Self-hosted builds don't set it. Without it, `daemon.identity.present` answers `unsupported` and everyone is unverified.

## Who can steer

Settings → Factory → Who can steer controls one computer. The owner is locked
and always allowed while their identity is fresh. Approved emails match only
verified, unexpired identities; the owner UID, not the email, establishes ownership.
Anyone else follows **Ask me** or **Block**. Ask me shows an actionable owner
notice; Block leaves the connection able to watch. This differs from removing
or blocking a connection below.

Allowing a verified email saves the approval for future devices. An approval for
an unverified device lasts for its logical session only. Identity changes,
session destruction, changed policy and cold daemon restart clear device grants.
A transient socket reconnect with the private resumption credential retains them.
Settings → People shows viewing/steering labels and lets the owner allow or block
an existing viewer again. Policy saves use a revision; stale or failed saves keep
the local draft and grant no authority.

Agent starts, messages, approvals, Factory commands, terminal input, uploads and
configuration changes require steering at daemon admission. Viewers can observe
shared workspace/project files, agents and explicit read-only plugin methods;
they cannot read raw daemon configuration or register browser automation hosts.
Factory observations do not launch retries, reattach agents or restart a Planner.
A shared daemon password proves connection access, not owner approval. On an
owned host, the agent MCP endpoint requires the private per-run capability
already injected into agents, so it cannot bypass the WebSocket policy.

Owner, connection blocks and steering policy live in `people.json`. A damaged
permissions file stops host startup and stays in place for restoration. Never
rename it away and restart as an unowned host: that would grant every paired
connection control. CLI/Docker hosts with no desktop owner retain their existing
trusted-session behavior.

## Remove and block

The owner, or the desktop's local session, can remove any session except their own and except a session signed in as the owner.

Remove sends `daemon.people.removed` to the session, closes its sockets with close code `4403` ("Removed by host"), and deletes its resumable entry so the reconnect grace cannot bring it back. The in-band notice is needed because the relay does not forward the daemon's close code; relay clients see 1012.

The client treats either signal as terminal: it stops reconnecting and its disconnect reason is "The owner removed you from this computer." `ensureConnected()` does nothing afterwards; only an explicit `connect()` tries again (`packages/client/src/daemon-client.ts`, `markRemovedByHost`). The app's host runtime also stops probing that host, because a probe would otherwise open a new client and reconnect. The host shows the message as its connection error until the user presses Retry.

Remove and block also records the session's `clientId`, and its uid when verified, in `people.json`. A blocked `clientId` is refused at `hello`; a blocked uid is refused when it presents a token, on any device. `daemon.people.unblock` removes an entry. Only a manager sees the block list.

## Protocol

Gate People on `server_info.features.multiplayer` and steering once on `features.multiplayerSteering`. The additive schemas live in `packages/protocol/src/multiplayer/rpc-schemas.ts` and `steering.ts`. Open sets on the wire (client type, device type, transport) are strings, so a new value never fails an older parser.

| RPC                               | Who                                | What                                                             |
| --------------------------------- | ---------------------------------- | ---------------------------------------------------------------- |
| `daemon.owner.set.request`        | desktop local session              | `owner: { uid, email } \| null`                                  |
| `daemon.identity.present.request` | any session                        | `idToken: string \| null` → identity or cleared binding          |
| `daemon.people.list.request`      | any session                        | `people[]`, `blocked[]` (managers only), `canManage`, `hasOwner` |
| `daemon.people.remove.request`    | owner or desktop local session     | `sessionId`, `block?`                                            |
| `daemon.people.unblock.request`   | owner or desktop local session     | `blockId`                                                        |
| `daemon.steering.get.request`     | any session                        | policy, revision, current access; pending requests for managers  |
| `daemon.steering.set.request`     | owner or desktop local session     | policy and expected revision                                     |
| `daemon.steering.decide.request`  | owner or desktop local session     | allow/block a connected session                                  |
| `daemon.people.changed` (push)    | sessions observing People/steering | People or steering changed; fetch again                          |
| `daemon.people.removed` (push)    | the removed session                | `blocked?`; sent just before the 4403 close                      |

Each person has `sessionId`, `clientType`, `deviceType` (from the heartbeat), `transport`, `local`, `connectedAt`, `focusedAgentId`, `identity`, `isOwner`, `isYou` and optional `canSteer`/`steeringStatus`. The list holds live reconnectable sessions with at least one socket; plugin and Hub sessions are not people.

The WebSocket server handles these RPCs (`handlePeopleRequest` in `packages/server/src/server/websocket-server.ts`) because they span sessions. The rules live in `packages/server/src/server/identity/people-service.ts`.

## Message authors

The daemon records the actor when it admits a prompt. Client display names, request fields, provider echoes and provider history cannot claim a verified person. Signed-in prompts keep the verified uid/email and the owner status at that time; unsigned or expired sessions keep an unverified-device label. Agent-scoped MCP sends and child initial prompts keep the calling agent id and current title. Top-level MCP sends remain labelled MCP client. This attribution is evidence, never permission.

Canonical authors survive provider message-id reconciliation, accepted steering, native history hydration, durable timeline reload and the client replica cache. Version 6 client caches discarded authors while retaining authoritative coverage; the correction discards that disposable cache so the daemon can refill it. Legacy durable records stay unknown. A forwarded pair card describes the quoted agent context; its text envelope does not authenticate the sender. The submitting person or device remains the recorded actor. Factory plugin submissions do not yet carry a person on whose behalf the plugin acted.

The chat shows an initial beside submitted messages when authors differ, a device or agent speaks, or loaded history cannot establish an owner-only conversation. Hover/focus on desktop and tap/long-press in compact layouts reveal the label. Pending local messages have no invented author; mixed legacy records say Author not recorded. Complete owner-only conversations keep this chrome hidden.

The optional `user_message.author` wire field has an open kind string. The app gates authorship once on `features.agentMessageAuthors` (`COMPAT(agentMessageAuthors)`). Adding this flag also lets the client send the widened nullable identity request; an older host receives only string tokens.

## Settings → People

Host settings → Access → People (`packages/app/src/people/`) lists the live sessions: the owner first, then you, then others by connect time. Each row shows the email's initial in a round avatar (a device icon when unverified), the email or "Unverified device", the device, the transport and how long ago it connected, with muted "Owner" and "You" labels. A manager gets a row menu with Remove and Remove and block, each confirmed, and a Blocked section with Unblock. Hosts without `features.multiplayer` show "Update this host to see who is connected".

The device label comes from the hello `clientType` and the heartbeat `deviceType`: CLI or MCP is CLI, a mobile heartbeat is Phone, a web heartbeat over loopback is This computer, other web is Browser.

When the daemon has a password, the desktop renderer passes its already
authenticated loopback credential to main after connection and reconnection.
Main checks the server id against its own managed daemon and retains the
credential only in memory, scoped to that daemon home. It sends the owner through
the existing WebSocket bearer protocol. The stored daemon configuration contains
a password hash, so reading it cannot authenticate this connection. Remote and
relay credentials are never used for local owner registration.

## Remaining acceptance

- Attribute Factory station messages to the person on whose behalf they were sent.
- Show live viewer/steerer presence in the agent header.
- Complete native sign-in and verify real accounts across desktop, browser, phone, direct connections and relay.

The local steering regressions use ephemeral signed identities, real WebSocket/HTTP traffic and trusted plugin subprocesses. They do not prove Google OAuth, native sign-in or relay acceptance.
