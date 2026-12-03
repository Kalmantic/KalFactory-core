# Multiplayer

Several devices can reach one host through direct connections or an encrypted
relay. Pairing decides who can connect. Steering approval decides who can send
commands. Current builds require no Firebase login.

People, message authorship and host-wide steering policy are built. Live
viewer/steerer presence and the real-device/direct/relay matrix remain open.

## Local ownership

A fresh desktop-managed daemon creates a local owner in
`$OPENKALS_HOME/people.json`. An upgrade preserves an existing owner and its
policy. CLI/Docker hosts without an owner retain trusted-session behavior.
Never clear a saved owner to fix local access: that would give paired viewers
control of an unowned host.

The desktop connects to its loopback daemon through its private Electron IPC
transport, including when the daemon uses TCP. Main opens the WebSocket without
a browser Origin and forwards the existing password subprotocol. The daemon
recognizes local desktop authority only when all of these hold:

- The daemon is desktop-managed.
- The connection is direct over loopback or a local socket.
- No browser Origin or proxy forwarding headers are present.
- The connection is reconnectable and is not a plugin session.

Plain browsers and relay clients use their normal transport and do not inherit
this authority. Electron main refuses non-loopback TCP destinations on the local
transport. A password is still required when configured; it grants connection
access, not remote steering approval.

## Identity and older clients

Current builds neither restore Firebase account credentials nor present Google
identity tokens. Historical verified identities and their ownership remain
supported by the additive protocol for older clients. Their binding,
expiry and approval checks still apply; a matching email or client id never
establishes ownership.

The private resumption credential described in
[architecture.md](architecture.md#websocket-protocol) proves session resumption.
A client id alone cannot recover a session's identity or steering grant. Remove
and block invalidates the retained session and its credential.

## Who can steer

Settings → Factory → Who can steer controls one computer. The local desktop is
always allowed. A legacy account owner remains allowed while its identity is
fresh. Historical approved emails match only verified, unexpired identities;
current unsigned devices use session approvals.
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
- Verify account-free sharing across desktop, browser, phone, direct connections and relay.

The local steering regressions use ephemeral signed identities, real WebSocket/HTTP traffic and trusted plugin subprocesses. They do not prove Google OAuth, native sign-in or relay acceptance.
