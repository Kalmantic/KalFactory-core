import { z } from "zod";
import type { ProviderSnapshotEntry } from "../agent-sdk-types.js";

const Choice = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto") }),
  z.object({ mode: z.literal("prefer"), binding: z.string() }),
  z.object({ mode: z.literal("require"), binding: z.string() }),
]);
const Template = z.object({
  defaultModelChoice: Choice,
  stations: z.array(z.object({ modelChoice: Choice.optional() })),
});

/** Require current, selectable model evidence for each effective station choice;
 * automatic choices are covered by the host-wide ready-models gate. */
export function verifySquadModels(
  template: unknown,
  entries: readonly ProviderSnapshotEntry[],
): void {
  const parsed = Template.parse(template);
  const bindings = new Set(
    entries.flatMap((entry) => {
      if (!entry.enabled || entry.status !== "ready") return [];
      return (entry.models ?? [])
        .filter((model) => model.isSelectable !== false)
        .map((model) => `${entry.provider}/${model.id}`);
    }),
  );
  if (bindings.size === 0) throw new Error("No ready selectable models are available on this host");
  for (const station of parsed.stations) {
    const choice = station.modelChoice ?? parsed.defaultModelChoice;
    // Automatic choices resolve from the host catalog at run time; the
    // ready-models gate above is their selectable evidence.
    if (choice.mode === "auto") continue;
    if (!bindings.has(choice.binding))
      throw new Error(`Model ${choice.binding} is not currently available on this host`);
  }
}
