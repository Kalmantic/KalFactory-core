import { afterEach, describe, expect, it } from "vitest";
import { AccountServiceError } from "./account-session.js";
import { googleAuthContinueUrl } from "./google-sign-in-callback.js";
import {
  deliverGoogleAuthReturn,
  resetGoogleAuthReturnForTests,
  takeQueuedGoogleAuthReturn,
  waitForGoogleAuthReturn,
} from "./google-sign-in-return.js";

afterEach(() => {
  resetGoogleAuthReturnForTests();
});

describe("google auth return inbox", () => {
  it("ignores attempt A OS callback while B is the actual current waiter", async () => {
    const abortA = new AbortController();
    const waitingA = waitForGoogleAuthReturn(abortA.signal, "state-A");
    void waitingA.catch(() => undefined);
    abortA.abort();
    await expect(waitingA).rejects.toMatchObject({ code: "google_timeout" });
    const abortB = new AbortController();
    const waitingB = waitForGoogleAuthReturn(abortB.signal, "state-B");
    expect(deliverGoogleAuthReturn("openfactory://auth/google?code=old&state=state-A")).toBe(
      "ignored",
    );
    expect(takeQueuedGoogleAuthReturn()).toBeNull();
    expect(deliverGoogleAuthReturn("openfactory://auth/google?code=current&state=state-B")).toBe(
      "waited",
    );
    expect((await waitingB).searchParams.get("code")).toBe("current");
  });
  it("delivers to a waiter registered before the OS callback", async () => {
    const abort = new AbortController();
    const waiting = waitForGoogleAuthReturn(abort.signal, "state-test");
    expect(
      deliverGoogleAuthReturn("openfactory://auth/google?code=in-flight&state=state-test"),
    ).toBe("waited");
    const url = await waiting;
    expect(url.href).toBe(`${googleAuthContinueUrl()}?code=in-flight&state=state-test`);
    expect(takeQueuedGoogleAuthReturn()).toBeNull();
  });

  it("queues a cold-start return until takeQueued", () => {
    expect(deliverGoogleAuthReturn("openfactory://auth/google?code=cold&state=state-test")).toBe(
      "queued",
    );
    expect(deliverGoogleAuthReturn("openkals://auth/google?code=x")).toBeNull();
    const url = takeQueuedGoogleAuthReturn();
    expect(url?.href).toBe(`${googleAuthContinueUrl()}?code=cold&state=state-test`);
    expect(takeQueuedGoogleAuthReturn()).toBeNull();
  });

  it("lets wait consume a return that arrived first", async () => {
    expect(
      deliverGoogleAuthReturn("openfactory://auth/google?error=access_denied&state=state-test"),
    ).toBe("queued");
    const url = await waitForGoogleAuthReturn(new AbortController().signal, "state-test");
    expect(url.searchParams.get("error")).toBe("access_denied");
  });

  it("discards a queued stale return when a different attempt begins", async () => {
    expect(deliverGoogleAuthReturn("openfactory://auth/google?code=stale&state=state-A")).toBe(
      "queued",
    );
    const waiting = waitForGoogleAuthReturn(new AbortController().signal, "state-B");
    expect(deliverGoogleAuthReturn("openfactory://auth/google?code=current&state=state-B")).toBe(
      "waited",
    );
    expect((await waiting).searchParams.get("code")).toBe("current");
  });

  it.each(["?code=one", "?code=one&state=", "?code=one&state=one&state=two"])(
    "ignores missing or ambiguous state %s",
    (query) => {
      expect(deliverGoogleAuthReturn(`openfactory://auth/google${query}`)).toBe("ignored");
      expect(takeQueuedGoogleAuthReturn()).toBeNull();
    },
  );

  it("times out the waiter when the browser never returns", async () => {
    const abort = new AbortController();
    const waiting = waitForGoogleAuthReturn(abort.signal, "state-test");
    abort.abort();
    await expect(waiting).rejects.toBeInstanceOf(AccountServiceError);
    await expect(waiting).rejects.toMatchObject({ code: "google_timeout" });
  });
});
