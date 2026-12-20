import { describe, expect, it } from "vitest";

import { readWorkerHardware } from "./hardware.js";

describe("readWorkerHardware", () => {
  it("labels a non-Mac worker as a local test", () => {
    const hardware = readWorkerHardware();
    if (process.platform === "darwin") {
      expect(hardware.localTest).toBe(false);
      expect(hardware.badge).toContain("Built on a Mac by KalFactory R Edition");
      expect(hardware.machine.length).toBeGreaterThan(0);
      return;
    }
    expect(hardware.localTest).toBe(true);
    expect(hardware.badge).toContain("Local test worker");
    expect(hardware.badge).toContain("not a Mac");
    expect(hardware.badge).not.toContain("Built on a Mac");
  });
});
