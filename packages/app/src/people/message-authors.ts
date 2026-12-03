import { isUnreconciledLocalUserMessage, type StreamItem } from "@/types/stream";

/** An incomplete history cannot establish that nobody else has spoken. */
export function shouldShowMessageAuthors(input: {
  tail: readonly StreamItem[];
  head: readonly StreamItem[];
  historyComplete: boolean;
}): boolean {
  let ownerUid: string | undefined;
  let recorded = false;
  let unknown = false;
  for (const item of [...input.tail, ...input.head]) {
    if (item.kind !== "user_message" || isUnreconciledLocalUserMessage(item)) continue;
    const author = item.author;
    if (!author) {
      unknown = true;
      continue;
    }
    recorded = true;
    if (author.kind !== "person" || !author.isOwner || !author.uid) return true;
    if (ownerUid && ownerUid !== author.uid) return true;
    ownerUid = author.uid;
  }
  return recorded && (!input.historyComplete || unknown);
}
