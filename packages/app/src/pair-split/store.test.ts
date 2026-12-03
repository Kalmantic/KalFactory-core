import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value)),
    removeItem: vi.fn(async (key: string) => void storage.delete(key)),
  },
}));

import { usePairSplitStore } from "./store";

const KEY = "srv:wks";

async function loadSaved(blob: unknown) {
  storage.set("pair-split-state", JSON.stringify(blob));
  await usePairSplitStore.persist.rehydrate();
  return usePairSplitStore.getState();
}

describe("saved pair split state", () => {
  beforeEach(() => {
    storage.clear();
    usePairSplitStore.setState({ pairs: {}, maxPairsPerWorkspace: 2 });
  });

  it("loads a pair saved by the one-pair version as one pair of the workspace", async () => {
    const state = await loadSaved({
      state: { pairs: { [KEY]: { left: "ada", right: "lin" } } },
      version: 1,
    });
    expect(state.pairs).toEqual({ [KEY]: [{ left: "ada", right: "lin", color: 0 }] });
    expect(state.maxPairsPerWorkspace).toBe(2);
    // The old pair is still there after the next save, in the new shape.
    state.pair(KEY, "kai", "mo");
    await vi.waitFor(() =>
      expect(JSON.parse(storage.get("pair-split-state")!)).toEqual({
        state: {
          pairs: {
            [KEY]: [
              { left: "ada", right: "lin", color: 0 },
              { left: "kai", right: "mo", color: 1 },
            ],
          },
          maxPairsPerWorkspace: 2,
        },
        version: 2,
      }),
    );
  });

  it("loads several pairs and the saved limit", async () => {
    const state = await loadSaved({
      state: {
        pairs: {
          [KEY]: [
            { left: "ada", right: "lin", color: 3 },
            { left: "kai", right: "mo", color: 0 },
          ],
        },
        maxPairsPerWorkspace: 4,
      },
      version: 2,
    });
    expect(state.pairs[KEY]).toHaveLength(2);
    expect(state.pairs[KEY]![0]!.color).toBe(3);
    expect(state.maxPairsPerWorkspace).toBe(4);
  });

  it("keeps the limit inside 1–5", () => {
    usePairSplitStore.getState().setMaxPairsPerWorkspace(9);
    expect(usePairSplitStore.getState().maxPairsPerWorkspace).toBe(5);
    usePairSplitStore.getState().setMaxPairsPerWorkspace(0);
    expect(usePairSplitStore.getState().maxPairsPerWorkspace).toBe(1);
  });

  it("pairs up to the limit and unpairs one pair at a time", () => {
    const store = usePairSplitStore.getState();
    store.pair(KEY, "ada", "lin");
    store.pair(KEY, "kai", "mo");
    store.pair(KEY, "ivy", "zed");
    expect(usePairSplitStore.getState().pairs[KEY]).toHaveLength(2);
    usePairSplitStore.getState().unpair(KEY, "mo");
    expect(usePairSplitStore.getState().pairs[KEY]).toEqual([
      { left: "ada", right: "lin", color: 0 },
    ]);
  });
});
