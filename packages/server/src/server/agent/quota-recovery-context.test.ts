import { expect, test } from "vitest";
import type { AgentTimelineItem } from "./agent-sdk-types.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";
import { formatSystemNotificationPrompt } from "./agent-prompt.js";
import { buildQuotaRecoveryContext, nativeGoalRequestId } from "./quota-recovery-context.js";

const source = {
  origin: "created",
  historyPrimed: true,
  recoveryContextComplete: true,
  persistence: null,
} as const;

test.each(["person", "device"])(
  "a new %s request owns the next task while agent steering does not reset it",
  (kind) => {
    const context = buildQuotaRecoveryContext(
      source,
      rows(
        {
          type: "user_message",
          text: "Earlier task",
          messageId: "earlier",
          author: { kind, label: "Owner" },
        },
        {
          type: "user_message",
          text: "New authorized task",
          messageId: "new-human-task",
          author: { kind, label: "Owner" },
        },
        {
          type: "user_message",
          text: "Agent follow-up",
          messageId: "agent-steering",
          author: { kind: "agent", label: "Partner" },
        },
      ),
    );
    expect(context).toMatchObject({ kind: "ready", taskId: "new-human-task" });
  },
);
function rows(...items: AgentTimelineItem[]): AgentTimelineRow[] {
  return items.map((item, seq) => ({ seq, timestamp: "2026-11-18T00:00:00Z", item }));
}

test("a repeated human goal has new intent while pause/resume and agent steering retain it", () => {
  const history = rows({ type: "user_message", text: "/goal Finish", messageId: "first" });
  expect(nativeGoalRequestId(history, "Finish")).toBe("first");
  history.push(
    ...rows(
      {
        type: "user_message",
        text: "/goal Finish",
        messageId: "second",
        author: { kind: "person", label: "Owner" },
      },
      { type: "user_message", text: "/goal resume", messageId: "resume" },
      {
        type: "user_message",
        text: "/goal Finish",
        messageId: "partner",
        author: { kind: "agent", label: "Partner" },
      },
    ),
  );
  expect(nativeGoalRequestId(history, "Finish")).toBe("second");
  expect(nativeGoalRequestId(history, "Different native goal")).toBeUndefined();
});

test("retains earlier constraints, current instructions and attribution without treating tool output as proof", () => {
  const context = buildQuotaRecoveryContext(
    source,
    rows(
      { type: "user_message", text: "Do not publish or reset the budget.", messageId: "first" },
      { type: "assistant_message", text: "Files may have changed; tests have not run." },
      {
        type: "user_message",
        text: "Fix the next failure.",
        clientMessageId: "latest",
        author: { kind: "user", label: "Owner" },
      },
      {
        type: "user_message",
        text: "Please review my changes.",
        author: { kind: "agent", label: "Checker" },
      },
    ),
  );
  expect(context.kind).toBe("ready");
  if (context.kind !== "ready") throw new Error(context.detail);
  expect(context.taskId).toBe("latest");
  expect(context.text).toContain("Do not publish or reset the budget.");
  expect(context.text).toContain("Fix the next failure.");
  expect(context.text).toContain('"label":"Checker"');
  expect(context.text).toContain("Files may have changed; tests have not run.");
  expect(context.text).toContain(
    "Earlier tool outputs are omitted and are not verification evidence.",
  );
});

test("automatic handoffs do not nest into later recovery or reset the human task identity", () => {
  const context = buildQuotaRecoveryContext(
    source,
    rows(
      { type: "user_message", text: "Finish the original work", messageId: "human-task" },
      {
        type: "user_message",
        text: formatSystemNotificationPrompt("Earlier automatic handoff"),
        clientMessageId: "auto-1",
        author: { kind: "system", label: "Healer" },
      },
    ),
  );
  expect(context.kind).toBe("ready");
  if (context.kind !== "ready") throw new Error(context.detail);
  expect(context.taskId).toBe("human-task");
  expect(context.text).not.toContain("Earlier automatic handoff");
});

test("oversized instructions remain explicit missing evidence rather than dropping earlier constraints", () => {
  expect(
    buildQuotaRecoveryContext(source, rows({ type: "user_message", text: "x".repeat(48_001) })),
  ).toEqual({
    kind: "not_recorded",
    detail:
      "Complete task instructions exceed the bounded handoff; a readable export is not recorded.",
  });
});

test.each([
  { ...source, origin: undefined },
  { ...source, origin: "imported" as const },
  { ...source, historyPrimed: false },
  { ...source, recoveryContextComplete: false },
])("unknown, imported or rich-content history is not guessed", (record) => {
  expect(
    buildQuotaRecoveryContext(record, rows({ type: "user_message", text: "See the attachment" })),
  ).toEqual({
    kind: "not_recorded",
    detail: "Conversation origin or complete history: not recorded.",
  });
});
