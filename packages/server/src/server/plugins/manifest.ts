import { readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { PluginIdSchema } from "@openkals/protocol/messages";

const MANIFEST_FILENAME = "openkals-plugin.json";
const PluginManifestSchema = z
  .object({
    id: PluginIdSchema,
    version: z.string().min(1).optional(),
  })
  .strict();

export type PluginManifest = z.infer<typeof PluginManifestSchema>;

export function readDeclaredPluginVersion(directory: string): string | undefined {
  try {
    const raw = JSON.parse(
      readFileSync(path.join(directory, MANIFEST_FILENAME), "utf8"),
    ) as unknown;
    if (raw === null || typeof raw !== "object" || !("version" in raw)) return undefined;
    const version = raw.version;
    if (typeof version !== "string") return undefined;
    const trimmed = version.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

export async function readPluginManifest(directory: string): Promise<PluginManifest> {
  const manifestPath = path.join(directory, MANIFEST_FILENAME);
  const info = await stat(manifestPath).catch(() => null);
  if (!info?.isFile()) throw new Error(`Plugin manifest is missing: ${manifestPath}`);
  return PluginManifestSchema.parse(JSON.parse(await readFile(manifestPath, "utf8")));
}
