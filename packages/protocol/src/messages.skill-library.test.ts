import { describe, expect, it } from "vitest";
import {
  ServerInfoStatusPayloadSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "./messages";

describe("skills library protocol", () => {
  it("parses each import source and refuses an unknown one", () => {
    for (const source of [
      { kind: "git", url: "https://github.com/a/b", ref: "main", subpath: "skills/x" },
      { kind: "url", url: "https://example.com/SKILL.md" },
      { kind: "local", path: "/Users/me/skills/x" },
    ]) {
      expect(
        SessionInboundMessageSchema.safeParse({
          type: "skills.library.preview_import.request",
          requestId: "r1",
          source,
        }).success,
      ).toBe(true);
    }
    expect(
      SessionInboundMessageSchema.safeParse({
        type: "skills.library.preview_import.request",
        requestId: "r1",
        source: { kind: "ftp", url: "ftp://x" },
      }).success,
    ).toBe(false);
  });

  it("parses a snapshot with a source kind this app does not know yet", () => {
    expect(
      SessionOutboundMessageSchema.safeParse({
        type: "skills.library.list.response",
        payload: {
          requestId: "r2",
          root: "/home/.openkals/skills",
          revision: 3,
          skills: [
            {
              id: "review-agent",
              name: "Review Agent",
              description: "Find bugs",
              enabled: true,
              source: { kind: "marketplace", url: "https://example.com" },
              path: "/home/.openkals/skills/review-agent",
              installedAt: "2026-11-12T00:00:00.000Z",
              updatedAt: "2026-11-12T00:00:00.000Z",
              fileCount: 1,
              totalBytes: 10,
              futureField: true,
            },
          ],
          builtin: [],
        },
      }).success,
    ).toBe(true);
  });

  it("keeps the capability optional for older daemons", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({ status: "server_info", serverId: "old", features: {} })
        .features.skillLibrary,
    ).toBeUndefined();
  });
});
