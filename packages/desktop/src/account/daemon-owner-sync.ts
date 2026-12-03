import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";

export interface DaemonOwner {
  readonly uid: string;
  readonly email: string | null;
}

/**
 * Keeps the desktop-managed daemon's owner equal to the signed-in account.
 *
 * The account service reports definite transitions only (signed in, signed
 * out, token revoked). A failed refresh is not a transition, so a network
 * blip never clears the owner. Until the first transition the owner is
 * unknown and nothing is sent.
 */
export interface DaemonOwnerSync {
  accountChanged(owner: DaemonOwner | null): void;
  /** The daemon (re)started or the app finished booting: send the current owner again. */
  daemonReady(): void;
}

interface LocalOwnerDaemon {
  serverId: string;
  home: string;
  status: string;
  listen: string | null;
  desktopManaged: boolean;
}

/** The desktop owns the destination; the renderer supplies only a credential it already used. */
export function createDaemonOwnerConnection(input: {
  readStatus(): Promise<LocalOwnerDaemon>;
  initialPassword?: string;
  send?: typeof sendDaemonOwner;
}) {
  let credential: { serverId: string; home: string; password: string } | null = null;
  let updates: Promise<void> = Promise.resolve();
  const send = input.send ?? sendDaemonOwner;

  function running(status: LocalOwnerDaemon): status is LocalOwnerDaemon & { listen: string } {
    return status.status === "running" && Boolean(status.listen) && status.desktopManaged;
  }

  return {
    authenticated(connection: { serverId: string; password: string }): Promise<boolean> {
      // Status reads can overlap. Apply credentials in renderer connection order.
      const result = updates.then(async () => {
        const status = await input.readStatus();
        if (!running(status) || connection.serverId !== status.serverId) return false;
        credential = { ...connection, home: status.home };
        return true;
      });
      updates = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
    async send(owner: DaemonOwner | null): Promise<void> {
      const status = await input.readStatus();
      if (!running(status)) throw new Error("The desktop-managed daemon is not running");
      const password =
        credential?.serverId === status.serverId && credential.home === status.home
          ? credential.password
          : input.initialPassword;
      await send({ listen: status.listen, owner, ...(password ? { password } : {}) });
    },
  };
}

export function createDaemonOwnerSync(input: {
  send(owner: DaemonOwner | null): Promise<void>;
  /** Restores the account session, which reports a transition when it resolves. */
  restoreAccount(): Promise<void>;
  log(message: string, fields?: Record<string, unknown>): void;
}): DaemonOwnerSync {
  let owner: DaemonOwner | null | "unknown" = "unknown";
  let tail: Promise<void> = Promise.resolve();

  function push(): void {
    const value = owner;
    if (value === "unknown") return;
    tail = tail
      .then(() => input.send(value))
      .then(
        () => input.log("sent the account owner to the daemon", { hasOwner: value !== null }),
        (error: unknown) =>
          input.log("could not send the account owner to the daemon", {
            error: error instanceof Error ? error.message : String(error),
          }),
      );
  }

  return {
    accountChanged(next) {
      if (
        owner !== "unknown" &&
        (next === null ? owner === null : owner?.uid === next.uid && owner.email === next.email)
      ) {
        return;
      }
      owner = next;
      push();
    },
    daemonReady() {
      if (owner === "unknown") {
        void input.restoreAccount().catch(() => undefined);
        return;
      }
      push();
    },
  };
}

const OWNER_RPC_TIMEOUT_MS = 10_000;

/** `daemon status` listen value to a WebSocket URL: TCP, Unix socket or Windows pipe. */
export function daemonWebSocketUrl(listen: string): string {
  const trimmed = listen.trim();
  if (trimmed.startsWith("unix://")) return `ws+unix://${trimmed.slice("unix://".length)}:/ws`;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\\\")) return `ws+unix://${trimmed}:/ws`;
  return `ws://${trimmed}/ws`;
}

/**
 * Sends `daemon.owner.set` over a short-lived local connection. Node's `ws`
 * sends no Origin header, which is part of how the daemon recognizes the
 * desktop's own local session.
 */
export function sendDaemonOwner(input: {
  listen: string;
  owner: DaemonOwner | null;
  password?: string;
}): Promise<void> {
  const url = daemonWebSocketUrl(input.listen);
  const requestId = `owner-${randomUUID()}`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      url,
      input.password ? [`openkals.bearer.${input.password}`] : undefined,
    );
    let settled = false;
    const finish = (error: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.close(1000, "Owner sent");
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(
      () => finish(new Error("The daemon did not answer the owner request")),
      OWNER_RPC_TIMEOUT_MS,
    );
    let helloAcknowledged = false;
    ws.once("open", () => {
      ws.send(
        JSON.stringify({
          type: "hello",
          clientId: `desktop-owner-${randomUUID()}`,
          clientType: "cli",
          protocolVersion: 1,
        }),
      );
    });
    ws.on("message", (data) => {
      let frame: { type?: string; message?: { type?: string; payload?: Record<string, unknown> } };
      try {
        frame = JSON.parse(String(data));
      } catch {
        return;
      }
      const message = frame.message;
      if (frame.type !== "session" || !message) return;
      if (!helloAcknowledged && message.type === "status") {
        helloAcknowledged = true;
        const features = message.payload?.features as Record<string, unknown> | undefined;
        if (features?.multiplayer !== true) {
          finish(null);
          return;
        }
        ws.send(
          JSON.stringify({
            type: "session",
            message: { type: "daemon.owner.set.request", requestId, owner: input.owner },
          }),
        );
        return;
      }
      if (
        message.type === "daemon.owner.set.response" &&
        message.payload?.requestId === requestId
      ) {
        const error = message.payload.error as { message?: string } | null | undefined;
        finish(message.payload.ok === true ? null : new Error(error?.message ?? "Refused"));
      }
    });
    ws.once("error", (error) => finish(error));
    ws.once("close", () => finish(new Error("The daemon closed the owner connection")));
  });
}
