import { describe, expect, it } from "vitest";
import {
  createDesktopAccountFormOwner,
  openDesktopAccountForm,
} from "./desktop-account-form-model";
import type { AccountCommandResult, AccountSnapshot } from "./types";

function deferredResult() {
  let resolve: (result: AccountCommandResult) => void = () => {
    throw new Error("Result port is not ready");
  };
  const promise = new Promise<AccountCommandResult>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe("desktop account form", () => {
  it("offers Microsoft and prevents another provider from starting while it is pending", async () => {
    const result = deferredResult();
    const started: string[] = [];
    const signedIn: AccountSnapshot[] = [];
    const model = openDesktopAccountForm({
      google: async () => {
        started.push("google");
        return result.promise;
      },
      microsoft: async () => {
        started.push("microsoft");
        return result.promise;
      },
      signedIn: (snapshot) => signedIn.push(snapshot),
    });

    const completion = model.signIn("microsoft");
    expect(model.getState()).toEqual({ status: "pending", provider: "microsoft" });
    await model.signIn("google");
    expect(started).toEqual(["microsoft"]);
    const snapshot: AccountSnapshot = {
      signedIn: true,
      displayName: "Test user",
      email: "test@example.invalid",
    };
    result.resolve({ ok: true, snapshot });
    await completion;
    expect(signedIn).toEqual([snapshot]);
    expect(model.getState()).toEqual({ status: "idle", error: null });
    model.close();
  });

  it("keeps a provider failure visible and allows retrying with Google", async () => {
    const signedIn: AccountSnapshot[] = [];
    const snapshot: AccountSnapshot = { signedIn: true, displayName: null, email: null };
    const model = openDesktopAccountForm({
      google: async () => ({ ok: true, snapshot }),
      microsoft: async () => ({
        ok: false,
        code: "account_exists_with_different_credential",
        message: "Use your existing provider",
      }),
      signedIn: (value) => signedIn.push(value),
    });

    await model.signIn("microsoft");
    expect(model.getState()).toEqual({
      status: "idle",
      error: "account_exists_with_different_credential",
    });
    expect(signedIn).toEqual([]);
    await model.signIn("google");
    expect(signedIn).toEqual([snapshot]);
    expect(model.getState()).toEqual({ status: "idle", error: null });
    model.close();
  });

  it("shows a safe retryable error when the desktop transport rejects", async () => {
    const model = openDesktopAccountForm({
      google: async () => ({ ok: true, snapshot: { signedIn: false } }),
      microsoft: async () => {
        throw new Error("private transport detail");
      },
      signedIn: () => {
        throw new Error("Failed sign-in must not publish an account");
      },
    });

    await model.signIn("microsoft");
    expect(model.getState()).toEqual({ status: "idle", error: "unavailable" });
    await model.signIn("google");
    expect(model.getState()).toEqual({ status: "idle", error: "unavailable" });
    model.close();
  });

  it("does not publish a late sign-in or notify observers after the form closes", async () => {
    const result = deferredResult();
    const signedIn: AccountSnapshot[] = [];
    const observed: string[] = [];
    const model = openDesktopAccountForm({
      google: () => result.promise,
      microsoft: () => result.promise,
      signedIn: (snapshot) => signedIn.push(snapshot),
    });
    model.subscribe(() => observed.push(model.getState().status));
    const completion = model.signIn("microsoft");
    model.close();
    result.resolve({
      ok: true,
      snapshot: { signedIn: true, displayName: null, email: null },
    });
    await completion;
    await model.signIn("google");
    expect(signedIn).toEqual([]);
    expect(observed).toEqual(["pending"]);
  });

  it("creates a fresh active form after lifecycle replay without accepting the old result", async () => {
    const microsoft = deferredResult();
    const google = deferredResult();
    const signedIn: AccountSnapshot[] = [];
    const owner = createDesktopAccountFormOwner({
      google: () => google.promise,
      microsoft: () => microsoft.promise,
      signedIn: (snapshot) => signedIn.push(snapshot),
    });
    const releaseFirst = owner.attach();
    const oldCompletion = owner.signIn("microsoft");
    releaseFirst();
    const releaseNext = owner.attach();
    expect(owner.getState()).toEqual({ status: "idle", error: null });
    const currentCompletion = owner.signIn("google");
    releaseFirst();
    microsoft.resolve({
      ok: true,
      snapshot: { signedIn: true, displayName: "Old", email: "old@example.invalid" },
    });
    await oldCompletion;
    expect(owner.getState()).toEqual({ status: "pending", provider: "google" });
    expect(signedIn).toEqual([]);
    const current: AccountSnapshot = {
      signedIn: true,
      displayName: "Current",
      email: "current@example.invalid",
    };
    google.resolve({ ok: true, snapshot: current });
    await currentCompletion;
    expect(signedIn).toEqual([current]);
    expect(owner.getState()).toEqual({ status: "idle", error: null });
    releaseNext();
  });

  it("forwards subscriptions only while attached and rejects overlapping owners", async () => {
    const started: string[] = [];
    const unavailable: AccountCommandResult = {
      ok: false,
      code: "unavailable",
      message: "Unavailable",
    };
    const owner = createDesktopAccountFormOwner({
      google: async () => {
        started.push("google");
        return unavailable;
      },
      microsoft: async () => {
        started.push("microsoft");
        return unavailable;
      },
      signedIn: () => {
        throw new Error("Failed sign-in must not publish an account");
      },
    });
    const observed: string[] = [];
    const unsubscribe = owner.subscribe(() => observed.push(owner.getState().status));
    await owner.signIn("microsoft");
    expect(started).toEqual([]);
    const release = owner.attach();
    expect(() => owner.attach()).toThrow("already has an active attachment");
    await owner.signIn("google");
    expect(observed).toEqual(["idle", "pending", "idle"]);
    unsubscribe();
    release();
    await owner.signIn("microsoft");
    const releaseNext = owner.attach();
    expect(owner.getState()).toEqual({ status: "idle", error: null });
    expect(started).toEqual(["google"]);
    expect(observed).toEqual(["idle", "pending", "idle"]);
    releaseNext();
  });
});
