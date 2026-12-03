import { createHash } from "node:crypto";
import { z } from "zod";
import { SquadCitationSchema, type SquadCitation } from "./squad-proposal.js";
import type { AgentTimelineRow } from "../agent-timeline-store-types.js";

export const SquadHistoryAuthorizationSchema = z
  .object({
    agentId: z.string().min(1),
    citations: z.array(SquadCitationSchema).max(800),
    selectionId: z.string().min(1).max(128).optional(),
    clearIfSelectionId: z.string().min(1).max(128).optional(),
  })
  .strict()
  .refine(
    (value) => !value.clearIfSelectionId || (!value.selectionId && value.citations.length === 0),
  );

/** Match the bounded canonical excerpt algorithm used by factory.squad.history.read. */
export function verifySelectedHistory(input: {
  hostId: string;
  workspaceId: string;
  citations: readonly SquadCitation[];
  sources: ReadonlyMap<
    string,
    { workspaceId: string | null; title: string | null; rows: readonly AgentTimelineRow[] }
  >;
}): void {
  const allowed = new Set<string>();
  for (const [agentId, source] of input.sources) {
    if (source.workspaceId !== input.workspaceId)
      throw new Error("A selected session belongs to another workspace");
    let remaining = 2400;
    for (const row of source.rows.slice(-40)) {
      if (row.item.type !== "user_message" && row.item.type !== "assistant_message") continue;
      const text = row.item.text.trim();
      if (!text) continue;
      if (remaining <= 0) break;
      const excerpt = text.slice(0, Math.min(1200, remaining));
      remaining -= excerpt.length;
      allowed.add(
        JSON.stringify({
          hostId: input.hostId,
          agentId,
          workspaceId: input.workspaceId,
          title: source.title?.trim() || agentId,
          sequenceStart: row.seq,
          sequenceEnd: row.seq,
          timestamp: row.timestamp,
          excerptSha256: createHash("sha256").update(excerpt).digest("hex"),
        }),
      );
    }
  }
  for (const citation of input.citations) {
    const normalized = SquadCitationSchema.parse(citation);
    if (!allowed.has(JSON.stringify(normalized)))
      throw new Error("A selected history citation is invalid or no longer matches the session");
  }
}
