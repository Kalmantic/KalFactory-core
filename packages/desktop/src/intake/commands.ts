import { safeStorage } from "electron";
import { z } from "zod";

import type { DesktopCommandHandler } from "../settings/desktop-settings-commands.js";
import {
  intakeDeps,
  recordIntakeResult,
  refreshIntake,
  saveIntakeSources,
  skipIntake,
  triageIntake,
  type IntakeDeps,
} from "./engine.js";
import { IntakeSourceSchema } from "./model.js";
import { encryptedSecretStore, fileSecretStore } from "./secrets.js";

const SaveArgsSchema = z.object({
  sources: z.array(IntakeSourceSchema),
  tokens: z.record(z.string(), z.string()).optional(),
});

const TriageArgsSchema = z.object({
  itemId: z.string().min(1),
  action: z.enum(["accept", "reject", "merge"]),
  mergeIntoId: z.string().nullable().optional(),
});

const ResultArgsSchema = z.object({
  itemId: z.string().min(1),
  resultUrl: z.string().min(1),
});

function encryptionAvailable(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false;
  const linuxPlaintext =
    process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text";
  return !linuxPlaintext;
}

export function intakeDepsFor(home: string): IntakeDeps {
  if (!encryptionAvailable()) return intakeDeps(fileSecretStore(home), "file");
  const secrets = encryptedSecretStore(home, {
    encrypt: (value) => safeStorage.encryptString(value),
    decrypt: (value) => safeStorage.decryptString(value),
  });
  return intakeDeps(secrets, "encrypted");
}

export function createIntakeHandlers(home: () => string): Record<string, DesktopCommandHandler> {
  return {
    intake_snapshot: () => refreshIntake(home(), intakeDepsFor(home())),
    intake_skip: () => {
      skipIntake(home());
      return refreshIntake(home(), intakeDepsFor(home()));
    },
    intake_save_sources: (args) => {
      const parsed = SaveArgsSchema.parse(args ?? {});
      return saveIntakeSources(home(), parsed.sources, parsed.tokens ?? {}, intakeDepsFor(home()));
    },
    intake_refresh: () => refreshIntake(home(), intakeDepsFor(home())),
    intake_triage: (args) => triageIntake(home(), TriageArgsSchema.parse(args ?? {})),
    intake_record_result: (args) =>
      recordIntakeResult(home(), ResultArgsSchema.parse(args ?? {}), intakeDepsFor(home())),
  };
}
