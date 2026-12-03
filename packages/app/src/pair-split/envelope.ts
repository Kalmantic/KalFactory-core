// Pair context travels in text because structured attachments are not retained in the
// submitted prompt. The host records the submitting actor separately; this envelope is not
// authenticated authorship. A small tagged envelope lets the receiving agent read plain
// instructions and the app draw the collapsed card. It is written for the agent,
// in English, and is never translated.

export type PairIntent = "opinion" | "review" | "adversarial" | "instruct";
/** What was sent: one message, a selected part of one, or the whole session. */
export type PairSentKind = "message" | "part" | "session";

export const PAIR_INTENTS: readonly PairIntent[] = ["opinion", "review", "adversarial", "instruct"];

/** What the receiving agent is asked to do; Instruct carries only your own words. */
export const PAIR_INTENT_ASK: Record<PairIntent, string> = {
  opinion: "What's your read on this?",
  review: "Review this: what is wrong or missing, and what would you change?",
  adversarial: "Argue against this. How does it break?",
  instruct: "",
};

const PROJECT_CONTEXT_LINE =
  "You both work in the same project. Check its code and docs before you answer.";
const BODY_LIMIT = 200_000;

export interface PairMessage {
  /** The sending agent's name, as its tab shows it. */
  from: string;
  kind: PairSentKind;
  intent: PairIntent;
  /** The ask: your note when you wrote one, else the intent's own question. */
  ask: string;
  body: string;
  projectContext: boolean;
}

function attribute(value: string): string {
  return value.replace(/["<>\n\r]/g, " ").trim();
}

function quotedLabel(message: Pick<PairMessage, "from" | "kind">): string {
  if (message.kind === "session") return `${message.from}'s session so far:`;
  if (message.kind === "part") return `Part of a message from ${message.from}:`;
  return `${message.from} wrote:`;
}

/** The ask a send carries: the note you typed wins over the intent's stock question. */
export function pairAsk(intent: PairIntent, note: string): string {
  return note.trim() || PAIR_INTENT_ASK[intent];
}

/** A send needs something to ask: Instruct has no stock question, so it needs your note. */
export function canSendPairMessage(intent: PairIntent, note: string, body: string): boolean {
  return body.trim().length > 0 && pairAsk(intent, note).length > 0;
}

export function buildPairMessageText(message: PairMessage): string {
  const from = attribute(message.from) || "the other agent";
  const body = message.body.trim().slice(0, BODY_LIMIT);
  return [
    `<pair-message from="${from}" kind="${message.kind}" intent="${message.intent}" context="${message.projectContext ? "yes" : "no"}">`,
    message.ask.trim(),
    ...(message.projectContext ? ["", PROJECT_CONTEXT_LINE] : []),
    "",
    quotedLabel({ from, kind: message.kind }),
    "<quoted>",
    body,
    "</quoted>",
    "</pair-message>",
  ].join("\n");
}

const ENVELOPE =
  /^<pair-message from="([^"]*)" kind="(message|part|session)" intent="(opinion|review|adversarial|instruct)" context="(yes|no)">\n([\s\S]*)\n<\/pair-message>\s*$/;

/** Reads a message back; null for any text that is not exactly one pair message. */
export function parsePairMessageText(text: string): PairMessage | null {
  const match = ENVELOPE.exec(text.trim());
  if (!match) return null;
  const [, from, kind, intent, context, inner] = match;
  const open = inner!.indexOf("\n<quoted>\n");
  const close = inner!.lastIndexOf("\n</quoted>");
  if (open < 0 || close < open) return null;
  const ask = inner!.slice(0, open).split("\n")[0]!.trim();
  return {
    from: from!,
    kind: kind as PairSentKind,
    intent: intent as PairIntent,
    ask,
    body: inner!.slice(open + "\n<quoted>\n".length, close),
    projectContext: context === "yes",
  };
}
