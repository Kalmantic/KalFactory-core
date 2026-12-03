import { afterEach, describe, expect, it } from "vitest";
import {
  createBrowserSignInCapture,
  type BrowserSignInCapturePorts,
} from "./google-sign-in-browser.js";
import { googleAuthContinueUrl } from "./google-sign-in-callback.js";
import {
  deliverGoogleAuthReturn,
  resetGoogleAuthReturnForTests,
  takeQueuedGoogleAuthReturn,
  waitForGoogleAuthReturn,
} from "./google-sign-in-return.js";

const authUri = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=state-test";
const callback = "openfactory://auth/google?code=from-browser&state=state-test";

afterEach(() => {
  resetGoogleAuthReturnForTests();
});

describe("browser sign-in capture with typed ports and actual inbox", () => {
  it("registers the state waiter and claims the protocol before opening the browser", async () => {
    const order: string[] = [];
    const capture = createBrowserSignInCapture({
      waitForReturn: (signal, state) => {
        order.push("wait");
        return waitForGoogleAuthReturn(signal, state);
      },
      claimProtocol: () => {
        order.push("claim");
      },
      openExternal: async (url) => {
        order.push("open");
        expect(url).toBe(authUri);
        expect(deliverGoogleAuthReturn("openfactory://auth/google?code=stale&state=old")).toBe(
          "ignored",
        );
        expect(deliverGoogleAuthReturn(callback)).toBe("waited");
      },
    });
    expect((await capture(authUri)).href).toBe(
      `${googleAuthContinueUrl()}?code=from-browser&state=state-test`,
    );
    expect(order).toEqual(["wait", "claim", "open"]);
  });

  it("consumes an already queued matching state without replacing its callback", async () => {
    expect(deliverGoogleAuthReturn(callback)).toBe("queued");
    let opens = 0;
    const capture = captureWith({
      openExternal: async () => {
        opens++;
      },
    });
    expect((await capture(authUri)).searchParams.get("code")).toBe("from-browser");
    expect(takeQueuedGoogleAuthReturn()).toBeNull();
    expect(opens).toBe(1);
  });

  it("returns matching cancellation to the service without choosing a provider", async () => {
    const capture = captureWith({
      openExternal: async () => {
        expect(
          deliverGoogleAuthReturn("openfactory://auth/google?error=access_denied&state=state-test"),
        ).toBe("waited");
      },
    });
    expect((await capture(authUri)).searchParams.get("error")).toBe("access_denied");
  });

  it("aborts and joins its actual inbox waiter when browser-open fails", async () => {
    let child: AbortSignal | undefined;
    const capture = captureWith({
      waitForReturn: (signal, state) => {
        child = signal;
        return waitForGoogleAuthReturn(signal, state);
      },
      openExternal: async () => {
        throw new Error("sensitive raw browser error");
      },
    });
    await expect(capture(authUri)).rejects.toMatchObject({
      code: "google_unavailable",
      message: "Google sign-in is unavailable",
    });
    expect(child?.aborted).toBe(true);
    expect(deliverGoogleAuthReturn(callback)).toBe("queued");
  });

  it("aborts its waiter without opening a browser when protocol claim fails", async () => {
    let opens = 0;
    const capture = captureWith({
      claimProtocol: () => {
        throw new Error("protocol failure");
      },
      openExternal: async () => {
        opens++;
      },
    });
    await expect(capture(authUri)).rejects.toMatchObject({ code: "google_unavailable" });
    expect(opens).toBe(0);
    expect(deliverGoogleAuthReturn(callback)).toBe("queued");
  });

  it("detaches the parent abort bridge after a successful capture", async () => {
    const parent = new AbortController();
    let child: AbortSignal | undefined;
    const capture = captureWith({
      waitForReturn: (signal, state) => {
        child = signal;
        return waitForGoogleAuthReturn(signal, state);
      },
      openExternal: async () => {
        deliverGoogleAuthReturn(callback);
      },
    });
    await capture(authUri, parent.signal);
    parent.abort();
    expect(child?.aborted).toBe(false);
  });

  it("settles parent abort while browser-open is pending without leaving an active waiter", async () => {
    const parent = new AbortController();
    const opened = deferred();
    const releaseOpen = deferred();
    const originalOpen = releaseOpen.promise;
    const capture = captureWith({
      openExternal: () => {
        opened.resolve();
        return originalOpen;
      },
    });
    const pending = capture(authUri, parent.signal);
    void pending.catch(() => undefined);
    try {
      await opened.promise;
      parent.abort();
      await expect(withDeadline(pending)).rejects.toMatchObject({ code: "google_timeout" });
      expect(deliverGoogleAuthReturn(callback)).toBe("queued");
    } finally {
      parent.abort();
      releaseOpen.resolve();
      await originalOpen;
      await pending.catch(() => undefined);
    }
  });

  it("rejects an already aborted parent before admitting any port", async () => {
    const parent = new AbortController();
    parent.abort();
    const calls: string[] = [];
    const capture = captureWith({
      claimProtocol: () => {
        calls.push("claim");
      },
      waitForReturn: async () => {
        calls.push("wait");
        return new URL(googleAuthContinueUrl());
      },
      openExternal: async () => {
        calls.push("open");
      },
    });
    await expect(capture(authUri, parent.signal)).rejects.toMatchObject({ code: "google_timeout" });
    expect(calls).toEqual([]);
  });

  it.each(["success", "abort"])(
    "observes late OS-open rejection after logical %s without changing capture",
    async (outcome) => {
      const parent = new AbortController();
      const entered = deferred();
      const open = deferred();
      let child: AbortSignal | undefined;
      let opens = 0;
      const capture = captureWith({
        waitForReturn: (signal, state) => {
          child = signal;
          return waitForGoogleAuthReturn(signal, state);
        },
        openExternal: () => {
          opens++;
          entered.resolve();
          return open.promise;
        },
      });
      const pending = capture(authUri, parent.signal);
      void pending.catch(() => undefined);
      try {
        await entered.promise;
        if (outcome === "success") {
          expect(deliverGoogleAuthReturn(callback)).toBe("waited");
          expect((await withDeadline(pending)).searchParams.get("code")).toBe("from-browser");
        } else {
          parent.abort();
          await expect(withDeadline(pending)).rejects.toMatchObject({ code: "google_timeout" });
        }
        expect(child?.aborted).toBe(outcome === "abort");
        open.reject(new Error("sensitive late OS failure"));
        await open.promise.catch(() => undefined);
        expect(child?.aborted).toBe(outcome === "abort");
        expect(takeQueuedGoogleAuthReturn()).toBeNull();
        expect(opens).toBe(1);
      } finally {
        parent.abort();
        open.resolve();
        await open.promise.catch(() => undefined);
        await pending.catch(() => undefined);
      }
    },
  );

  it.each([
    "https://accounts.google.com/authorize",
    "http://accounts.google.com/authorize?state=one",
    "https://accounts.google.com/authorize?state=one&state=two",
  ])("rejects invalid authorization state/transport before browser admission: %s", async (uri) => {
    let opens = 0;
    const capture = captureWith({
      openExternal: async () => {
        opens++;
      },
    });
    await expect(capture(uri)).rejects.toMatchObject({ code: "google_unavailable" });
    expect(opens).toBe(0);
  });
});

function captureWith(overrides: Partial<BrowserSignInCapturePorts>) {
  return createBrowserSignInCapture({
    openExternal: async () => {},
    waitForReturn: waitForGoogleAuthReturn,
    claimProtocol: () => {},
    ...overrides,
  });
}

function deferred() {
  let resolve: () => void = () => {
    throw new Error("deferred not initialized");
  };
  let reject: (error: unknown) => void = () => {
    throw new Error("deferred not initialized");
  };
  const promise = new Promise<void>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function withDeadline<T>(pending: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Capture did not settle while OS open remained pending")),
          1_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
