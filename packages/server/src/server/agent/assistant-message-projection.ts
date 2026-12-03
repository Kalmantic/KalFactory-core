import type { AgentTimelineRow } from "./agent-timeline-store-types.js";
import type { AgentTimelineItem } from "./agent-sdk-types.js";

export const SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY = "\n\n---\n\n";

export interface LastLogicalAssistantSegment {
  text: string;
  parts: readonly { seq: number; text: string }[];
  firstSeq: number;
  lastSeq: number;
  turnId: string | undefined;
  /** Defined only for providers which supply a stable assistant item identity. */
  messageId: string | undefined;
  /** The nearest older assistant item, including one separated by tool rows. */
  previousAssistantMessageId: string | undefined;
  previousAssistantTurnId: string | undefined;
  /** Nearest stable assistant identity at/before this segment's end, stopping at a user row.
   * Independent of legacy text grouping, which can include id-less presentation rows. */
  nearestIdentifiedAssistantMessageId: string | undefined;
  nearestIdentifiedAssistantTurnId: string | undefined;
  /** A user turn separates this response from older assistant identities. */
  hasUserBoundaryBefore: boolean;
  /** A user row follows the durable prefix and blocks stitching into live rows. */
  hasTrailingUserBoundary: boolean;
  /** Explicit user turns after the durable prefix's last assistant chunk. */
  trailingUserTurnIds: readonly (string | undefined)[];
  /** The segment began at the first available row, so durable text may precede it. */
  startsAtBeginning: boolean;
}

function isTimelineRow(entry: AgentTimelineRow | AgentTimelineItem): entry is AgentTimelineRow {
  return "seq" in entry && "item" in entry;
}

interface ProjectionEntry {
  seq: number;
  item: AgentTimelineItem;
  turnId: string | undefined;
}

function isModelAssistant(
  item: AgentTimelineItem,
): item is Extract<AgentTimelineItem, { type: "assistant_message" }> {
  return item.type === "assistant_message" && item.source !== "system";
}
function isSystemAssistant(item: AgentTimelineItem): boolean {
  return item.type === "assistant_message" && item.source === "system";
}
function skipIdentifiedChunk(
  item: Extract<AgentTimelineItem, { type: "assistant_message" }>,
): boolean {
  return item.messageId === undefined || item.source === "system";
}

function compatibleTurnIds(left: string | undefined, right: string | undefined): boolean {
  return left === undefined || right === undefined || left === right;
}

function isSameTurnSteerBoundary(
  item: AgentTimelineItem,
  entryTurnId: string | undefined,
  messageId: string | undefined,
  turnId: string | undefined,
): boolean {
  return (
    item.type === "user_message" &&
    messageId !== undefined &&
    turnId !== undefined &&
    entryTurnId === turnId
  );
}

interface IdentifiedChunkMatch {
  messageId: string | undefined;
  turnId: string | undefined;
  entryMessageId: string | undefined;
  entryTurnId: string | undefined;
  crossedSameTurnSteerBoundary: boolean;
}

function matchesIdentifiedChunk(input: IdentifiedChunkMatch): boolean {
  return (
    input.entryMessageId === input.messageId &&
    compatibleTurnIds(input.turnId, input.entryTurnId) &&
    (!input.crossedSameTurnSteerBoundary || input.entryTurnId === input.turnId)
  );
}

function findPreviousAssistant(
  entryAt: (index: number) => ProjectionEntry,
  index: number,
): {
  messageId: string | undefined;
  turnId: string | undefined;
  hasUserBoundary: boolean;
} {
  for (let previous = index; previous >= 0; previous -= 1) {
    const entry = entryAt(previous);
    if (entry.item.type === "user_message") {
      return { messageId: undefined, turnId: undefined, hasUserBoundary: true };
    }
    if (entry.item.type === "assistant_message" && entry.item.source !== "system") {
      return { messageId: entry.item.messageId, turnId: entry.turnId, hasUserBoundary: false };
    }
  }
  return { messageId: undefined, turnId: undefined, hasUserBoundary: false };
}

function findNearestIdentifiedAssistant(
  entryAt: (index: number) => ProjectionEntry,
  index: number,
): { messageId: string | undefined; turnId: string | undefined } {
  for (let current = index; current >= 0; current -= 1) {
    const entry = entryAt(current);
    if (entry.item.type === "user_message") break;
    if (
      entry.item.type === "assistant_message" &&
      entry.item.source !== "system" &&
      entry.item.messageId !== undefined
    ) {
      return { messageId: entry.item.messageId, turnId: entry.turnId };
    }
  }
  return { messageId: undefined, turnId: undefined };
}

/**
 * Projects the latest logical assistant response without changing transcript
 * rows. Identified providers may stream one response in several same-id rows;
 * legacy id-less rows retain the historical contiguous concatenation behavior.
 */
export function projectLastLogicalAssistantSegment(
  entries: readonly (AgentTimelineRow | AgentTimelineItem)[],
  options?: { beforeSeq?: number },
): LastLogicalAssistantSegment | null {
  const entryAt = (index: number): ProjectionEntry => {
    const entry = entries[index]!;
    if (isTimelineRow(entry)) {
      return { seq: entry.seq, item: entry.item, turnId: entry.turnId };
    }
    return { seq: index + 1, item: entry, turnId: undefined };
  };

  let index = entries.length - 1;
  const beforeSeq = options?.beforeSeq;
  let hasTrailingUserBoundary = false;
  const trailingUserTurnIds: Array<string | undefined> = [];
  if (beforeSeq !== undefined) {
    while (index >= 0) {
      if (entryAt(index).seq < beforeSeq) break;
      index -= 1;
    }
  }
  while (index >= 0) {
    const item = entryAt(index).item;
    if (isModelAssistant(item)) break;
    if (entryAt(index).item.type === "user_message") {
      hasTrailingUserBoundary = true;
      trailingUserTurnIds.push(entryAt(index).turnId);
    }
    index -= 1;
  }
  if (index < 0) return null;

  const lastEntry = entryAt(index);
  const last = lastEntry.item;
  if (last.type !== "assistant_message") return null;
  const lastIndex = index;
  const messageId = last.messageId;
  const lastSeq = lastEntry.seq;
  const turnId = lastEntry.turnId;
  let firstSeq = lastSeq;
  const chunks = [last.text];
  const parts = [{ seq: lastEntry.seq, text: last.text }];
  index -= 1;

  if (messageId === undefined) {
    while (index >= 0) {
      const item = entryAt(index).item;
      if (isSystemAssistant(item)) {
        index -= 1;
        continue;
      }
      if (item.type !== "assistant_message") break;
      chunks.push(item.text);
      parts.push({ seq: entryAt(index).seq, text: item.text });
      firstSeq = entryAt(index).seq;
      index -= 1;
    }
  } else {
    let crossedSameTurnSteerBoundary = false;
    while (index >= 0) {
      const entry = entryAt(index);
      const item = entry.item;
      if (item.type === "user_message") {
        if (!isSameTurnSteerBoundary(item, entry.turnId, messageId, turnId)) break;
        crossedSameTurnSteerBoundary = true;
        index -= 1;
        continue;
      }
      if (item.type === "assistant_message") {
        if (skipIdentifiedChunk(item)) {
          index -= 1;
          continue;
        }
        if (
          !matchesIdentifiedChunk({
            messageId,
            turnId,
            entryMessageId: item.messageId,
            entryTurnId: entry.turnId,
            crossedSameTurnSteerBoundary,
          })
        ) {
          break;
        }
        chunks.push(item.text);
        parts.push({ seq: entryAt(index).seq, text: item.text });
        firstSeq = entryAt(index).seq;
      }
      index -= 1;
    }
  }

  const previousAssistant = findPreviousAssistant(entryAt, index);
  const nearestIdentified = findNearestIdentifiedAssistant(entryAt, lastIndex);

  return {
    text: chunks.toReversed().join(""),
    parts: parts.toReversed(),
    firstSeq,
    lastSeq,
    turnId,
    messageId,
    previousAssistantMessageId: previousAssistant.messageId,
    previousAssistantTurnId: previousAssistant.turnId,
    nearestIdentifiedAssistantMessageId: nearestIdentified.messageId,
    nearestIdentifiedAssistantTurnId: nearestIdentified.turnId,
    hasUserBoundaryBefore: previousAssistant.hasUserBoundary,
    hasTrailingUserBoundary,
    trailingUserTurnIds,
    startsAtBeginning: index < 0,
  };
}

export function projectCodexMachineResult(
  segment: LastLogicalAssistantSegment | null,
): string | null {
  if (!segment) return null;
  const hasProvenSyntheticBoundary =
    segment.messageId !== undefined &&
    segment.previousAssistantMessageId !== undefined &&
    segment.previousAssistantMessageId !== segment.messageId &&
    (segment.turnId === undefined ||
      segment.previousAssistantTurnId === undefined ||
      segment.turnId === segment.previousAssistantTurnId) &&
    segment.text.startsWith(SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY);
  return hasProvenSyntheticBoundary
    ? segment.text.slice(SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY.length)
    : segment.text;
}

function sameLogicalMessage(
  durable: LastLogicalAssistantSegment,
  live: LastLogicalAssistantSegment,
): boolean {
  const sameMessage =
    (durable.messageId === undefined && live.messageId === undefined) ||
    (durable.messageId !== undefined && durable.messageId === live.messageId);
  const sameTurn =
    durable.turnId === undefined || live.turnId === undefined || durable.turnId === live.turnId;
  return sameMessage && sameTurn;
}

function hasSameTurnSteerBoundary(
  durable: LastLogicalAssistantSegment,
  live: LastLogicalAssistantSegment,
): boolean {
  return (
    durable.hasTrailingUserBoundary &&
    durable.messageId !== undefined &&
    live.messageId === durable.messageId &&
    durable.turnId !== undefined &&
    live.turnId === durable.turnId &&
    durable.trailingUserTurnIds.length > 0 &&
    durable.trailingUserTurnIds.every((turnId) => turnId === live.turnId)
  );
}

function combineParts(
  durable: LastLogicalAssistantSegment,
  live: LastLogicalAssistantSegment,
): readonly { seq: number; text: string }[] | null {
  const parts = new Map<number, string>();
  for (const part of durable.parts) {
    parts.set(part.seq, part.text);
  }
  for (const part of live.parts) {
    const existing = parts.get(part.seq);
    if (existing !== undefined && existing !== part.text) return null;
    parts.set(part.seq, part.text);
  }
  return [...parts.entries()]
    .sort(([left], [right]) => left - right)
    .map(([seq, text]) => ({ seq, text }));
}

/** Stitches only the latest owned logical response; durable history stays immutable. */
export function stitchLastLogicalAssistantSegments(input: {
  durable: LastLogicalAssistantSegment | null;
  live: LastLogicalAssistantSegment;
  durableTailIsAssistant: boolean;
}): LastLogicalAssistantSegment {
  const { durable, live, durableTailIsAssistant } = input;
  if (
    !live.startsAtBeginning ||
    !durable ||
    (durable.hasTrailingUserBoundary && !hasSameTurnSteerBoundary(durable, live))
  ) {
    return live;
  }
  if (!sameLogicalMessage(durable, live)) {
    return live.messageId === undefined
      ? live
      : {
          ...live,
          previousAssistantMessageId: durable.nearestIdentifiedAssistantMessageId,
          previousAssistantTurnId: durable.nearestIdentifiedAssistantTurnId,
        };
  }
  if (live.messageId === undefined && !durableTailIsAssistant) return live;
  const parts = combineParts(durable, live);
  if (!parts) return live;
  return {
    ...live,
    text: parts.map((part) => part.text).join(""),
    parts,
    firstSeq: parts[0]!.seq,
    lastSeq: parts.at(-1)!.seq,
    previousAssistantMessageId: durable.previousAssistantMessageId,
    previousAssistantTurnId: durable.previousAssistantTurnId,
  };
}
