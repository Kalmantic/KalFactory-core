import { describe, expect, it } from "vitest";
import { resolveNewChatModel } from "@/provider-selection/new-chat-model";
import {
  NEW_CHAT_MODEL_STORAGE_KEY,
  readNewChatModelDefault,
  writeNewChatModelDefault,
} from "./new-chat-model-storage";

describe("global new-chat model preference", () => {
  it("retains the saved default while a missing model falls back to priced Pi", async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: async (key: string) => {
        values.delete(key);
      },
    };
    const saved = { providerId: "codex", modelId: "temporarily-unavailable" };
    await writeNewChatModelDefault(storage, saved);
    const selected = resolveNewChatModel({
      explicitDefault: await readNewChatModelDefault(storage),
      entries: [
        {
          provider: "pi",
          status: "ready",
          enabled: true,
          models: [
            {
              provider: "pi",
              id: "openai/small",
              label: "Small",
              metadata: {
                tokenPricing: {
                  currency: "USD",
                  unit: "per-million-tokens",
                  source: "provider-catalog",
                  input: 0.1,
                  output: 0.4,
                },
              },
            },
          ],
        },
      ],
    });
    expect(selected).toEqual({ providerId: "pi", modelId: "openai/small" });
    expect(await readNewChatModelDefault(storage)).toEqual(saved);
  });

  it("stores the explicit model separately and returns to automatic without touching other preferences", async () => {
    const values = new Map([["@openkals:create-agent-preferences", "existing"]]);
    const storage = {
      getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: async (key: string) => {
        values.delete(key);
      },
    };
    expect(await readNewChatModelDefault(storage)).toBeNull();
    await writeNewChatModelDefault(storage, { providerId: "codex", modelId: "example" });
    expect(await readNewChatModelDefault(storage)).toEqual({
      providerId: "codex",
      modelId: "example",
    });
    await writeNewChatModelDefault(storage, null);
    expect(await readNewChatModelDefault(storage)).toBeNull();
    expect([...values]).toEqual([["@openkals:create-agent-preferences", "existing"]]);
    values.set(NEW_CHAT_MODEL_STORAGE_KEY, "invalid");
    expect(await readNewChatModelDefault(storage)).toBeNull();
  });
});
