import { z } from "zod";
import type { NewChatModelChoice } from "@/provider-selection/new-chat-model";

export const NEW_CHAT_MODEL_STORAGE_KEY = "@openkals:new-chat-model-default";
const ChoiceSchema = z.strictObject({
  providerId: z.string().trim().min(1),
  modelId: z.string().trim().min(1),
});
export interface NewChatModelStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}
export async function readNewChatModelDefault(
  storage: NewChatModelStorage,
): Promise<NewChatModelChoice | null> {
  const stored = await storage.getItem(NEW_CHAT_MODEL_STORAGE_KEY);
  if (stored === null) return null;
  try {
    const parsed = ChoiceSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
export async function writeNewChatModelDefault(
  storage: NewChatModelStorage,
  choice: NewChatModelChoice | null,
): Promise<void> {
  if (choice === null) await storage.removeItem(NEW_CHAT_MODEL_STORAGE_KEY);
  else
    await storage.setItem(NEW_CHAT_MODEL_STORAGE_KEY, JSON.stringify(ChoiceSchema.parse(choice)));
}
