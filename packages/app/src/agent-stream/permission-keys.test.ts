import { describe, expect, it } from "vitest";
import { permissionKeyDecision } from "./permission-keys";

describe("permissionKeyDecision", () => {
  it("approves and rejects with one key when the user is not typing", () => {
    expect(permissionKeyDecision({ key: "y", altKey: false, editableTarget: false })).toBe("allow");
    expect(permissionKeyDecision({ key: "n", altKey: false, editableTarget: false })).toBe("deny");
  });

  it("keeps y and n as text in the composer unless Alt is held", () => {
    expect(permissionKeyDecision({ key: "y", altKey: false, editableTarget: true })).toBeNull();
    expect(permissionKeyDecision({ key: "Y", altKey: true, editableTarget: true })).toBe("allow");
    expect(permissionKeyDecision({ key: "n", altKey: true, editableTarget: true })).toBe("deny");
  });
});
