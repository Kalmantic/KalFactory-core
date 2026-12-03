import type { AccountCommandResult, AccountErrorCode, AccountSnapshot } from "./types";

export type DesktopSignInProvider = "google" | "microsoft";

export type DesktopAccountFormState =
  | { readonly status: "idle"; readonly error: AccountErrorCode | null }
  | { readonly status: "pending"; readonly provider: DesktopSignInProvider };

interface DesktopAccountFormPorts {
  google(): Promise<AccountCommandResult>;
  microsoft(): Promise<AccountCommandResult>;
  signedIn(snapshot: AccountSnapshot): void;
}

export interface DesktopAccountFormModel {
  getState(): DesktopAccountFormState;
  subscribe(listener: () => void): () => void;
  signIn(provider: DesktopSignInProvider): Promise<void>;
  close(): void;
}

export interface DesktopAccountFormOwner extends Omit<DesktopAccountFormModel, "close"> {
  attach(): () => void;
}

export function createDesktopAccountFormOwner(
  input: DesktopAccountFormPorts,
): DesktopAccountFormOwner {
  const listeners = new Set<() => void>();
  let model = openDesktopAccountForm(input);
  let attached = false;
  let released = false;
  let generation = 0;
  let unsubscribe = model.subscribe(notify);

  function notify(): void {
    for (const listener of listeners) listener();
  }

  return {
    getState: () => model.getState(),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signIn: (provider) => (attached ? model.signIn(provider) : Promise.resolve()),
    attach() {
      if (attached) throw new Error("Desktop account form already has an active attachment");
      // Effect replay owns a new form; an old closed form can never publish again.
      if (released) {
        model = openDesktopAccountForm(input);
        unsubscribe = model.subscribe(notify);
      }
      attached = true;
      generation += 1;
      const lease = generation;
      notify();
      return () => {
        if (!attached || lease !== generation) return;
        attached = false;
        released = true;
        unsubscribe();
        model.close();
      };
    },
  };
}

export function openDesktopAccountForm(input: DesktopAccountFormPorts): DesktopAccountFormModel {
  let state: DesktopAccountFormState = { status: "idle", error: null };
  let closed = false;
  const listeners = new Set<() => void>();

  function publish(next: DesktopAccountFormState): void {
    if (closed) return;
    state = next;
    for (const listener of listeners) listener();
  }

  return {
    getState: () => state,
    subscribe(listener) {
      if (closed) return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async signIn(provider) {
      if (closed || state.status === "pending") return;
      publish({ status: "pending", provider });
      try {
        const result = await input[provider]();
        if (closed) return;
        if (!result.ok) {
          publish({ status: "idle", error: result.code });
          return;
        }
        if (!result.snapshot.signedIn) {
          publish({ status: "idle", error: "unavailable" });
          return;
        }
        publish({ status: "idle", error: null });
        input.signedIn(result.snapshot);
      } catch {
        publish({ status: "idle", error: "unavailable" });
      }
    },
    close() {
      closed = true;
      listeners.clear();
    },
  };
}
