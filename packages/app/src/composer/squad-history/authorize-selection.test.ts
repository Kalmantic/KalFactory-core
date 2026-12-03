import { expect, it, vi } from "vitest";
import { authorizeCurrentSquadHistory } from "./authorize-selection";

it("clears only its own authorization when navigation happens while the host is responding", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let current = true;
  let owner = "old";
  const clearIfOwned = vi.fn(async () => {
    if (owner === "old") owner = "";
  });
  const operation = authorizeCurrentSquadHistory({
    authorize: () => pending,
    clearIfOwned,
    isCurrent: () => current,
  });
  current = false;
  finish();
  expect(await operation).toBe(false);
  expect(owner).toBe("");
  expect(clearIfOwned).toHaveBeenCalledOnce();
});

it("does not revoke a newer selection after an old delayed response", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let owner = "old";
  const operation = authorizeCurrentSquadHistory({
    authorize: () => pending,
    clearIfOwned: async () => {
      if (owner === "old") owner = "";
    },
    isCurrent: () => false,
  });
  owner = "new";
  finish();
  expect(await operation).toBe(false);
  expect(owner).toBe("new");
});
