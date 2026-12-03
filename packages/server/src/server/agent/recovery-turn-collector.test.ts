import { expect, test } from "vitest";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { collectRecoveryTurnResult as collect } from "./recovery-turn-collector.js";
const collectRecoveryTurnResult: typeof collect = (stream, provider, turnId) =>
  collect(stream, provider, turnId, () => 1000);

async function* events(rows: AgentStreamEvent[]) {
  yield* rows;
}
test("continuation result keeps the exact terminal turn and excludes typed harness notices", async () => {
  const result = await collectRecoveryTurnResult(
    events([
      {
        type: "timeline",
        provider: "codex",
        turnId: "turn-one",
        item: { type: "assistant_message", text: '{"ok":true}', channel: "final" },
      },
      {
        type: "timeline",
        provider: "codex",
        turnId: "turn-one",
        item: { type: "assistant_message", source: "system", text: "[Healer] Continued" },
      },
      { type: "turn_completed", provider: "codex", turnId: "turn-one" },
    ]),
    "codex",
    "turn-one",
  );
  expect(result).toEqual({
    turnId: "turn-one",
    outcome: "completed",
    observedAt: 1000,
    resultText: '{"ok":true}',
    error: null,
  });
});

test.each(["claude", "codex", "pi"] as const)(
  "preserves failed %s output and error without substituting success",
  async (provider) => {
    expect(
      await collectRecoveryTurnResult(
        events([
          {
            type: "timeline",
            provider,
            turnId: "turn-one",
            item: { type: "assistant_message", text: "Partial work" },
          },
          {
            type: "turn_failed",
            provider,
            turnId: "turn-one",
            error: "Provider rejected this test",
          },
        ]),
        provider,
        "turn-one",
      ),
    ).toEqual({
      turnId: "turn-one",
      outcome: "failed",
      observedAt: 1000,
      resultText: "Partial work",
      error: "Provider rejected this test",
    });
  },
);
test("user Stop retains cancellation and partial work without granting a new turn", async () => {
  expect(
    await collectRecoveryTurnResult(
      events([
        {
          type: "timeline",
          provider: "claude",
          turnId: "turn-one",
          item: { type: "assistant_message", text: "Partial work" },
        },
        {
          type: "turn_canceled",
          provider: "claude",
          turnId: "turn-one",
          reason: "Stopped by user",
        },
      ]),
      "claude",
      "turn-one",
    ),
  ).toEqual({
    turnId: "turn-one",
    outcome: "canceled",
    observedAt: 1000,
    resultText: "Partial work",
    error: "Stopped by user",
  });
});
test.each([
  "missing terminal",
  "wrong terminal",
  "uncorrelated output",
  "wrong provider",
  "duplicate terminal",
  "post-terminal output",
  "oversized output",
  "stream failure",
  "missing startup turn",
])("withholds %s instead of reconstructing a result from idle", async (kind) => {
  const rows: AgentStreamEvent[] = [
    {
      type: "timeline",
      provider: "claude",
      turnId: "turn-one",
      item: { type: "assistant_message", text: "Partial work" },
    },
    { type: "turn_completed", provider: "claude", turnId: "turn-one" },
  ];
  if (kind === "missing terminal") rows.pop();
  if (kind === "wrong terminal")
    rows[1] = { type: "turn_completed", provider: "claude", turnId: "another-turn" };
  if (kind === "uncorrelated output") delete rows[0]!.turnId;
  if (kind === "wrong provider") rows[0]!.provider = "pi";
  if (kind === "duplicate terminal") rows.push(rows[1]!);
  if (kind === "post-terminal output") rows.push(rows[0]!);
  if (kind === "oversized output")
    rows[0] = {
      type: "timeline",
      provider: "claude",
      turnId: "turn-one",
      item: { type: "assistant_message", text: "x".repeat(1024 * 1024) },
    };
  async function* input() {
    yield* rows;
    if (kind === "stream failure") throw Error("Disconnected");
  }
  expect(
    await collectRecoveryTurnResult(
      input(),
      "claude",
      kind === "missing startup turn" ? undefined : "turn-one",
    ),
  ).toBeNull();
});
