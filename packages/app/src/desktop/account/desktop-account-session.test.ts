import { afterEach, describe, expect, it } from "vitest";
import {
  applyDesktopAccountEvent,
  getDesktopAccountSnapshot,
  setDesktopAccountSnapshot,
} from "./desktop-account-session";

afterEach(() => {
  setDesktopAccountSnapshot({ signedIn: false });
});

describe("desktop account events", () => {
  it("drops the gate when main broadcasts a signed-in snapshot", () => {
    setDesktopAccountSnapshot({ signedIn: false });
    applyDesktopAccountEvent({
      signedIn: true,
      displayName: "Kashi",
      email: "kashi@gmail.com",
    });
    expect(getDesktopAccountSnapshot()).toEqual({
      signedIn: true,
      displayName: "Kashi",
      email: "kashi@gmail.com",
    });
  });

  it("ignores payloads that are not an account snapshot", () => {
    setDesktopAccountSnapshot({ signedIn: false });
    applyDesktopAccountEvent("openfactory://auth/google?code=x");
    applyDesktopAccountEvent({ email: "kashi@gmail.com" });
    expect(getDesktopAccountSnapshot()).toEqual({ signedIn: false });
  });
});
