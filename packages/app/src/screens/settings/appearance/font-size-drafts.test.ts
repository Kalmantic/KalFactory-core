import { describe, expect, it } from "vitest";
import { createFontSizeDrafts } from "./font-size-drafts";

describe("Appearance font-size drafts", () => {
  it("commits a Size draft on section exit even without blur or submit", () => {
    const drafts = createFontSizeDrafts({ uiBaseFontSize: 15, codeFontSize: 12 });

    expect(drafts.edit("uiBaseFontSize", "21")).toBe("21");
    const first = drafts.begin(["uiBaseFontSize", "codeFontSize"]);
    expect(first).toMatchObject({
      updates: { uiBaseFontSize: 21 },
      drafts: { uiBaseFontSize: "21", codeFontSize: "12" },
    });
    expect(first.attempts).toHaveLength(1);
    expect(drafts.getCommitted()).toEqual({ uiBaseFontSize: 15, codeFontSize: 12 });
    expect(drafts.begin(["uiBaseFontSize", "codeFontSize"]).updates).toEqual({});
    drafts.succeed(first.attempts[0]);
    expect(drafts.getCommitted()).toEqual({ uiBaseFontSize: 21, codeFontSize: 12 });
  });

  it("commits both pending sizes together on exit", () => {
    const drafts = createFontSizeDrafts({ uiBaseFontSize: 15, codeFontSize: 12 });

    drafts.edit("uiBaseFontSize", "18");
    drafts.edit("codeFontSize", "20");

    expect(drafts.begin(["uiBaseFontSize", "codeFontSize"]).updates).toEqual({
      uiBaseFontSize: 18,
      codeFontSize: 20,
    });
  });

  it("does not write the blurred size again on exit and preserves the other draft", () => {
    const drafts = createFontSizeDrafts({ uiBaseFontSize: 15, codeFontSize: 12 });

    drafts.edit("uiBaseFontSize", "18");
    drafts.edit("codeFontSize", "20");

    expect(drafts.begin(["uiBaseFontSize"]).updates).toEqual({ uiBaseFontSize: 18 });
    expect(drafts.begin(["uiBaseFontSize", "codeFontSize"]).updates).toEqual({
      codeFontSize: 20,
    });
  });

  it("sanitizes digits, clamps bounds, and resets empty invalid drafts", () => {
    const drafts = createFontSizeDrafts({ uiBaseFontSize: 15, codeFontSize: 12 });

    expect(drafts.edit("uiBaseFontSize", "999px")).toBe("999");
    expect(drafts.begin(["uiBaseFontSize"])).toMatchObject({
      updates: { uiBaseFontSize: 21 },
      drafts: { uiBaseFontSize: "21", codeFontSize: "12" },
    });

    drafts.edit("codeFontSize", "");
    expect(drafts.begin(["codeFontSize"])).toMatchObject({
      updates: {},
      drafts: { uiBaseFontSize: "21", codeFontSize: "12" },
    });

    drafts.edit("codeFontSize", "1");
    expect(drafts.begin(["codeFontSize"]).updates).toEqual({ codeFontSize: 9 });
  });

  it("preserves a dirty draft across unrelated external settings updates", () => {
    const drafts = createFontSizeDrafts({ uiBaseFontSize: 15, codeFontSize: 12 });

    drafts.edit("uiBaseFontSize", "19");
    expect(drafts.reconcile({ uiBaseFontSize: 15, codeFontSize: 16 })).toEqual({
      uiBaseFontSize: "19",
      codeFontSize: "16",
    });
    expect(drafts.begin(["uiBaseFontSize", "codeFontSize"]).updates).toEqual({
      uiBaseFontSize: 19,
    });
  });

  it("restores the durable value after a failed attempt and retries its captured size", () => {
    const drafts = createFontSizeDrafts({ uiBaseFontSize: 15, codeFontSize: 12 });
    drafts.edit("uiBaseFontSize", "19");
    const [attempt] = drafts.begin(["uiBaseFontSize"]).attempts;

    expect(drafts.fail(attempt)).toEqual({
      field: "uiBaseFontSize",
      attempted: 19,
      saved: "15",
    });
    expect(drafts.getDrafts().uiBaseFontSize).toBe("15");
    expect(drafts.getCommitted().uiBaseFontSize).toBe(15);

    const retry = drafts.retry(attempt);
    expect(retry).toMatchObject({ updates: { uiBaseFontSize: 19 } });
    drafts.succeed(retry.attempts[0]);
    expect(drafts.getCommitted().uiBaseFontSize).toBe(19);
  });

  it("ignores a stale failure after a newer same-field edit, without touching Code", () => {
    const drafts = createFontSizeDrafts({ uiBaseFontSize: 15, codeFontSize: 12 });
    drafts.edit("uiBaseFontSize", "19");
    const [attempt] = drafts.begin(["uiBaseFontSize"]).attempts;
    drafts.edit("codeFontSize", "18");
    drafts.edit("uiBaseFontSize", "20");

    expect(drafts.fail(attempt)).toBeNull();
    expect(drafts.getDrafts()).toEqual({ uiBaseFontSize: "20", codeFontSize: "18" });
    expect(drafts.retry(attempt).attempts).toEqual([]);
  });

  it("saves a corrective revert when an older value is still pending", () => {
    const drafts = createFontSizeDrafts({ uiBaseFontSize: 15, codeFontSize: 12 });
    drafts.edit("uiBaseFontSize", "19");
    const [older] = drafts.begin(["uiBaseFontSize"]).attempts;
    drafts.edit("uiBaseFontSize", "15");
    const corrective = drafts.begin(["uiBaseFontSize"]);
    expect(corrective.updates).toEqual({ uiBaseFontSize: 15 });

    drafts.succeed(older);
    expect(drafts.getCommitted().uiBaseFontSize).toBe(19);
    expect(drafts.getDrafts().uiBaseFontSize).toBe("15");
    drafts.succeed(corrective.attempts[0]);
    expect(drafts.getCommitted().uiBaseFontSize).toBe(15);
  });

  it("retires a failed Size retry after an external saved Size without clearing Code's failure", () => {
    const drafts = createFontSizeDrafts({ uiBaseFontSize: 15, codeFontSize: 12 });
    drafts.edit("uiBaseFontSize", "19");
    const [sizeAttempt] = drafts.begin(["uiBaseFontSize"]).attempts;
    expect(drafts.fail(sizeAttempt)?.saved).toBe("15");
    drafts.edit("codeFontSize", "18");
    const [codeAttempt] = drafts.begin(["codeFontSize"]).attempts;
    expect(drafts.fail(codeAttempt)?.saved).toBe("12");

    expect(drafts.reconcile({ uiBaseFontSize: 21, codeFontSize: 12 })).toEqual({
      uiBaseFontSize: "21",
      codeFontSize: "12",
    });
    expect(drafts.isFailureCurrent(sizeAttempt)).toBe(false);
    expect(drafts.retry(sizeAttempt).attempts).toEqual([]);
    expect(drafts.isFailureCurrent(codeAttempt)).toBe(true);
    expect(drafts.retry(codeAttempt).updates).toEqual({ codeFontSize: 18 });
  });
});
