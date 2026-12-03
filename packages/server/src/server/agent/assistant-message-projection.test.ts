import { describe, expect, test } from "vitest";

import {
  projectCodexMachineResult,
  projectLastLogicalAssistantSegment,
  stitchLastLogicalAssistantSegments,
  SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY,
} from "./assistant-message-projection.js";
import type { AgentTimelineRow } from "./agent-timeline-store-types.js";

function assistant(
  seq: number,
  text: string,
  messageId?: string,
  turnId?: string,
): AgentTimelineRow {
  return {
    seq,
    timestamp: "2026-09-08T00:00:00.000Z",
    item: { type: "assistant_message", text, ...(messageId ? { messageId } : {}) },
    ...(turnId ? { turnId } : {}),
  };
}

function tool(seq: number): AgentTimelineRow {
  return {
    seq,
    timestamp: "2026-09-08T00:00:01.000Z",
    item: {
      type: "tool_call",
      callId: `tool-${seq}`,
      name: "Screenshot",
      detail: { type: "plain_text", text: "Screenshot captured" },
      status: "completed",
      error: null,
    },
  };
}

function user(seq: number, turnId?: string): AgentTimelineRow {
  return {
    seq,
    timestamp: "2026-09-08T00:00:01.000Z",
    item: { type: "user_message", text: "Next request" },
    ...(turnId ? { turnId } : {}),
  };
}

function screenshotPrefix(
  first: AgentTimelineRow[] = [assistant(1, "prior", "assistant-1", "turn-0")],
) {
  return [
    ...first,
    tool(3),
    assistant(4, "![Image](file:///wide.png)"),
    tool(5),
    assistant(6, "![Image](file:///compact.png)"),
  ];
}

describe("last logical assistant projection", () => {
  test.each(["before", "between", "after"] as const)(
    "system notices %s model chunks cannot enter a machine result",
    (position) => {
      const chunks = [assistant(1, '{"ok":'), assistant(3, "true}")];
      const notice: AgentTimelineRow = {
        ...assistant(2, "[Healer] Previous provider reached its usage limit"),
        item: {
          type: "assistant_message",
          source: "system",
          text: "[Healer] Previous provider reached its usage limit",
        },
      };
      let ordered: AgentTimelineRow[];
      if (position === "before") ordered = [notice, ...chunks];
      else if (position === "after") ordered = [...chunks, notice];
      else ordered = [chunks[0]!, notice, chunks[1]!];
      const rows = ordered.map((row, index) => Object.assign({}, row, { seq: index + 1 }));
      expect(projectLastLogicalAssistantSegment(rows)?.text).toBe('{"ok":true}');
    },
  );
  test("reconstructs a complete same-turn JSON message across an in-flight steer", () => {
    const receipt = JSON.stringify({
      station: "station_integration",
      evidence: { browser: "No login step" },
    });
    const splitAt = receipt.indexOf('"evidence"');
    const rows = [
      assistant(294, receipt.slice(0, splitAt), "msg-live", "foreground-turn-1"),
      user(360, "foreground-turn-1"),
      assistant(361, receipt.slice(splitAt), "msg-live", "foreground-turn-1"),
    ];

    const segment = projectLastLogicalAssistantSegment(rows);

    expect(segment?.text).toBe(receipt);
    expect(JSON.parse(segment?.text ?? "")).toEqual({
      station: "station_integration",
      evidence: { browser: "No login step" },
    });
  });

  test.each([
    ["a newer turn", "foreground-turn-2", "foreground-turn-2"],
    ["a missing user turn", undefined, "foreground-turn-1"],
    ["a missing assistant turn", "foreground-turn-1", undefined],
  ] as const)(
    "keeps an identified response split at %s separate",
    (_name, userTurnId, assistantTurnId) => {
      const segment = projectLastLogicalAssistantSegment([
        assistant(1, '{"station":', "msg-live", "foreground-turn-1"),
        user(2, userTurnId),
        assistant(3, '"integration"}', "msg-live", assistantTurnId),
      ]);

      expect(segment).toMatchObject({ text: '"integration"}', firstSeq: 3, lastSeq: 3 });
    },
  );

  test.each([
    ["a missing earlier assistant turn", undefined],
    ["an earlier assistant from another turn", "foreground-turn-2"],
  ] as const)(
    "keeps an identified response split at a steer separate when %s",
    (_name, prefixTurnId) => {
      const segment = projectLastLogicalAssistantSegment([
        assistant(1, '{"station":', "msg-live", prefixTurnId),
        user(2, "foreground-turn-1"),
        assistant(3, '"integration"}', "msg-live", "foreground-turn-1"),
      ]);

      expect(segment).toMatchObject({ text: '"integration"}', firstSeq: 3, lastSeq: 3 });
    },
  );

  test("strips one Codex presentation divider only after a proven different assistant item", () => {
    const json = '{"verdict":"needs_host_verification"}';
    const segment = projectLastLogicalAssistantSegment([
      assistant(1, "prior", "assistant-1", "turn-0"),
      {
        seq: 2,
        timestamp: "2026-09-08T00:00:01.000Z",
        item: { type: "tool_call", callId: "tool", name: "Read", status: "completed", error: null },
      },
      assistant(3, `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}${json}`, "assistant-2", "turn-0"),
    ]);

    expect(segment).toMatchObject({
      text: `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}${json}`,
      messageId: "assistant-2",
      previousAssistantMessageId: "assistant-1",
      firstSeq: 3,
      lastSeq: 3,
    });
    expect(projectCodexMachineResult(segment)).toBe(json);
  });

  test("retains a divider when identity cannot prove it is synthetic", () => {
    const dividerJson = `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}{"real":true}`;
    expect(
      projectCodexMachineResult(
        projectLastLogicalAssistantSegment([
          assistant(1, "first chunk", "assistant-1"),
          assistant(2, dividerJson, "assistant-1"),
        ]),
      ),
    ).toBe(`first chunk${dividerJson}`);
    expect(
      projectCodexMachineResult(
        projectLastLogicalAssistantSegment([assistant(1, "legacy"), assistant(2, dividerJson)]),
      ),
    ).toBe(`legacy${dividerJson}`);
  });

  test("keeps identified chunks in one response across tool rows", () => {
    const segment = projectLastLogicalAssistantSegment([
      assistant(1, "before ", "assistant-1"),
      {
        seq: 2,
        timestamp: "2026-09-08T00:00:01.000Z",
        item: { type: "tool_call", callId: "tool", name: "Read", status: "completed", error: null },
      },
      assistant(3, "after", "assistant-1"),
    ]);
    expect(segment).toMatchObject({
      text: "before after",
      messageId: "assistant-1",
      firstSeq: 1,
      lastSeq: 3,
    });
  });

  test("does not treat a literal divider after a user turn as synthetic", () => {
    const literal = `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}{"real":true}`;
    const segment = projectLastLogicalAssistantSegment([
      assistant(1, "prior", "assistant-1"),
      {
        seq: 2,
        timestamp: "2026-09-08T00:00:01.000Z",
        item: { type: "user_message", text: "next request" },
      },
      assistant(3, literal, "assistant-2"),
    ]);
    expect(segment).toMatchObject({
      text: literal,
      previousAssistantMessageId: undefined,
      hasUserBoundaryBefore: true,
    });
    expect(projectCodexMachineResult(segment)).toBe(literal);
  });

  test("does not treat a divider from a newer known turn as synthetic", () => {
    const literal = `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}{"real":true}`;
    const segment = projectLastLogicalAssistantSegment([
      assistant(1, "prior", "assistant-1", "turn-1"),
      assistant(2, literal, "assistant-2", "turn-2"),
    ]);
    expect(segment).toMatchObject({
      text: literal,
      turnId: "turn-2",
      previousAssistantTurnId: "turn-1",
    });
    expect(projectCodexMachineResult(segment)).toBe(literal);
  });

  test("scans only rows before the requested durable ownership boundary", () => {
    const segment = projectLastLogicalAssistantSegment(
      [assistant(1, "earlier", "assistant-1"), assistant(2, "live", "assistant-2")],
      { beforeSeq: 2 },
    );
    expect(segment).toMatchObject({ text: "earlier", firstSeq: 1, lastSeq: 1 });
  });

  test("marks a trailing durable user turn as a stitching barrier", () => {
    const segment = projectLastLogicalAssistantSegment([
      assistant(1, "prior", "assistant-1", "turn-1"),
      {
        seq: 2,
        timestamp: "2026-09-08T00:00:01.000Z",
        item: { type: "user_message", text: "new request" },
      },
      {
        seq: 3,
        timestamp: "2026-09-08T00:00:02.000Z",
        item: { type: "tool_call", callId: "tool", name: "Read", status: "completed", error: null },
      },
    ]);
    expect(segment).toMatchObject({
      text: "prior",
      hasTrailingUserBoundary: true,
    });
  });

  test("stitches exact sequence ownership without collapsing repeated text", () => {
    const durable = projectLastLogicalAssistantSegment([assistant(1, "ha", "assistant-1")]);
    const live = projectLastLogicalAssistantSegment([
      assistant(1, "ha", "assistant-1"),
      assistant(2, "ha", "assistant-1"),
    ]);
    expect(
      stitchLastLogicalAssistantSegments({
        durable,
        live: live!,
        durableTailIsAssistant: true,
      }),
    ).toMatchObject({ text: "haha", firstSeq: 1, lastSeq: 2 });
  });

  test("stitches a same-turn steer across the durable and live seam", () => {
    const receipt = '{"station":"station_integration","status":"complete"}';
    const splitAt = receipt.indexOf(",");
    const durable = projectLastLogicalAssistantSegment([
      assistant(1, receipt.slice(0, splitAt), "msg-live", "foreground-turn-1"),
      user(2, "foreground-turn-1"),
    ]);
    const live = projectLastLogicalAssistantSegment([
      assistant(3, receipt.slice(splitAt), "msg-live", "foreground-turn-1"),
    ]);

    const stitched = stitchLastLogicalAssistantSegments({
      durable,
      live: live!,
      durableTailIsAssistant: false,
    });

    expect(stitched.text).toBe(receipt);
    expect(JSON.parse(stitched.text)).toEqual({
      station: "station_integration",
      status: "complete",
    });
  });

  test.each([
    ["a different assistant message", "foreground-turn-1", "msg-other", "foreground-turn-1"],
    ["a different user turn", "foreground-turn-2", "msg-live", "foreground-turn-1"],
    ["a missing user turn", undefined, "msg-live", "foreground-turn-1"],
    ["a missing assistant turn", "foreground-turn-1", "msg-live", undefined],
  ] as const)(
    "does not stitch a durable user boundary with %s",
    (_name, userTurnId, liveMessageId, liveTurnId) => {
      const durable = projectLastLogicalAssistantSegment([
        assistant(1, "prefix", "msg-live", "foreground-turn-1"),
        user(2, userTurnId),
      ]);
      const live = projectLastLogicalAssistantSegment([
        assistant(3, "suffix", liveMessageId, liveTurnId),
      ]);

      expect(
        stitchLastLogicalAssistantSegments({
          durable,
          live: live!,
          durableTailIsAssistant: false,
        }).text,
      ).toBe("suffix");
    },
  );

  test("stitches identified chunks over a durable tool and defers a different-id divider", () => {
    const durable = projectLastLogicalAssistantSegment([
      assistant(1, "prefix", "assistant-1", "turn-0"),
      {
        seq: 2,
        timestamp: "2026-09-08T00:00:01.000Z",
        item: { type: "tool_call", callId: "tool", name: "Read", status: "completed", error: null },
      },
    ]);
    const sameIdLive = projectLastLogicalAssistantSegment([
      assistant(3, "suffix", "assistant-1", "turn-0"),
    ]);
    expect(
      stitchLastLogicalAssistantSegments({
        durable,
        live: sameIdLive!,
        durableTailIsAssistant: false,
      }).text,
    ).toBe("prefixsuffix");

    const json = '{"verdict":"reject","blocking":[]}';
    const differentIdLive = projectLastLogicalAssistantSegment([
      assistant(3, `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}${json}`, "assistant-2", "turn-0"),
    ]);
    expect(
      projectCodexMachineResult(
        stitchLastLogicalAssistantSegments({
          durable,
          live: differentIdLive!,
          durableTailIsAssistant: false,
        }),
      ),
    ).toBe(json);
  });

  test("finds a prior stable response across id-less presentation rows and a durable seam", () => {
    const durable = projectLastLogicalAssistantSegment([
      assistant(1, "prior", "assistant-1", "turn-0"),
      {
        seq: 2,
        timestamp: "2026-09-08T00:00:01.000Z",
        item: {
          type: "tool_call",
          callId: "shot",
          name: "Screenshot",
          detail: { type: "plain_text", text: "Screenshot captured" },
          status: "completed",
          error: null,
        },
      },
      assistant(3, "[screenshot presentation]"),
      {
        seq: 4,
        timestamp: "2026-09-08T00:00:02.000Z",
        item: {
          type: "tool_call",
          callId: "shot-2",
          name: "Screenshot",
          detail: { type: "plain_text", text: "Screenshot captured" },
          status: "completed",
          error: null,
        },
      },
      assistant(5, "[second screenshot presentation]"),
    ]);
    const json = '{"verdict":"reject","blocking":[]}';
    const live = projectLastLogicalAssistantSegment([
      {
        seq: 6,
        timestamp: "2026-09-08T00:00:03.000Z",
        item: {
          type: "tool_call",
          callId: "tail",
          name: "Read",
          detail: { type: "plain_text", text: "Read completed" },
          status: "completed",
          error: null,
        },
      },
      assistant(7, `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}${json}`, "assistant-2", "turn-0"),
    ]);
    expect(
      projectCodexMachineResult(
        stitchLastLogicalAssistantSegments({ durable, live: live!, durableTailIsAssistant: true }),
      ),
    ).toBe(json);
  });

  test("projects the complete multi-image transcript without changing presentation or finding text", () => {
    const json = '{"verdict":"reject","blocking":[{"issue":"/health could not connect"}]}';
    const rows = [
      ...screenshotPrefix(),
      tool(7),
      assistant(
        8,
        `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}${json.slice(0, 30)}`,
        "assistant-2",
        "turn-0",
      ),
      assistant(9, json.slice(30), "assistant-2", "turn-0"),
    ];
    const unchanged = structuredClone(rows);
    const segment = projectLastLogicalAssistantSegment(rows);
    expect(segment).toMatchObject({
      firstSeq: 8,
      lastSeq: 9,
      previousAssistantMessageId: "assistant-1",
      text: `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}${json}`,
    });
    expect(projectCodexMachineResult(segment)).toBe(json);
    expect(rows).toEqual(unchanged);
  });

  test.each([
    ["missing exact divider", screenshotPrefix(), '---\n{"literal":true}', "turn-0"],
    [
      "user barrier",
      screenshotPrefix([assistant(1, "prior", "assistant-1", "turn-0"), user(2)]),
      `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}{"literal":true}`,
      "turn-0",
    ],
    [
      "no identified predecessor",
      screenshotPrefix([assistant(1, "legacy")]),
      `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}{"literal":true}`,
      "turn-0",
    ],
    [
      "different turn",
      screenshotPrefix(),
      `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}{"literal":true}`,
      "turn-1",
    ],
  ] as const)(
    "retains literal text across screenshots and storage seams: %s",
    (_name, prefix, literal, turnId) => {
      const liveRows = [tool(7), assistant(8, literal, "assistant-2", turnId)];
      expect(
        projectCodexMachineResult(projectLastLogicalAssistantSegment([...prefix, ...liveRows])),
      ).toBe(literal);
      expect(
        projectCodexMachineResult(
          stitchLastLogicalAssistantSegments({
            durable: projectLastLogicalAssistantSegment(prefix),
            live: projectLastLogicalAssistantSegment(liveRows)!,
            durableTailIsAssistant: true,
          }),
        ),
      ).toBe(literal);
    },
  );

  test("retains an absorbed stable anchor without changing legacy id-less text grouping", () => {
    const rows = [
      assistant(1, "prior", "assistant-1", "turn-0"),
      assistant(2, "image-one"),
      assistant(3, "image-two"),
    ];
    const durable = projectLastLogicalAssistantSegment(rows);
    expect(durable).toMatchObject({
      text: "priorimage-oneimage-two",
      messageId: undefined,
      nearestIdentifiedAssistantMessageId: "assistant-1",
      nearestIdentifiedAssistantTurnId: "turn-0",
    });
    const json = '{"verdict":"reject","blocking":[]}';
    const live = projectLastLogicalAssistantSegment([
      assistant(4, `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}${json}`, "assistant-2", "turn-0"),
    ]);
    expect(
      projectCodexMachineResult(
        stitchLastLogicalAssistantSegments({ durable, live: live!, durableTailIsAssistant: true }),
      ),
    ).toBe(json);
  });

  test("keeps repeated same-id chunks around screenshots and refuses conflicting sequence overlap", () => {
    const durableRows = [
      ...screenshotPrefix(),
      assistant(7, `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}ha`, "assistant-2", "turn-0"),
    ];
    const durable = projectLastLogicalAssistantSegment(durableRows);
    const live = projectLastLogicalAssistantSegment([
      assistant(7, `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}ha`, "assistant-2", "turn-0"),
      assistant(8, "ha", "assistant-2", "turn-0"),
    ])!;
    expect(
      projectCodexMachineResult(
        stitchLastLogicalAssistantSegments({ durable, live, durableTailIsAssistant: true }),
      ),
    ).toBe("haha");
    const conflict = projectLastLogicalAssistantSegment([
      assistant(7, "different", "assistant-2", "turn-0"),
    ])!;
    expect(
      stitchLastLogicalAssistantSegments({ durable, live: conflict, durableTailIsAssistant: true }),
    ).toEqual(conflict);
  });

  test("refuses a durable trailing-user proof and preserves id-less tool separation", () => {
    const userBarrier = projectLastLogicalAssistantSegment([
      assistant(1, "prior", "assistant-1"),
      {
        seq: 2,
        timestamp: "2026-09-08T00:00:01.000Z",
        item: { type: "user_message", text: "next request" },
      },
    ]);
    const json = '{"literal":true}';
    const live = projectLastLogicalAssistantSegment([
      assistant(3, `${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}${json}`, "assistant-2"),
    ]);
    expect(
      projectCodexMachineResult(
        stitchLastLogicalAssistantSegments({
          durable: userBarrier,
          live: live!,
          durableTailIsAssistant: false,
        }),
      ),
    ).toBe(`${SYNTHETIC_ASSISTANT_MESSAGE_BOUNDARY}${json}`);

    const idlessDurable = projectLastLogicalAssistantSegment([assistant(1, "one")]);
    const idlessLive = projectLastLogicalAssistantSegment([assistant(2, "two")]);
    expect(
      stitchLastLogicalAssistantSegments({
        durable: idlessDurable,
        live: idlessLive!,
        durableTailIsAssistant: true,
      }).text,
    ).toBe("onetwo");
    expect(
      stitchLastLogicalAssistantSegments({
        durable: idlessDurable,
        live: idlessLive!,
        durableTailIsAssistant: false,
      }).text,
    ).toBe("two");
  });
});
