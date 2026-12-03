import { describe, expect, it } from "vitest";
import {
  formatDiskBytes,
  keepStorageSelection,
  parseFactoryArchive,
  parseFactoryDiskUsage,
  parseFactoryStorageScan,
  selectStorageReviewAvailability,
  storageReviewLines,
  storageReviewSummary,
  type FactoryStorageRow,
} from "./factory-storage";

function row(
  extra: Partial<FactoryStorageRow> & Pick<FactoryStorageRow, "factoryId">,
): FactoryStorageRow {
  return {
    name: "Atlas",
    status: "delivered",
    selectable: true,
    selected: true,
    cwd: "/factories/atlas",
    agentCount: null,
    workspaceCount: null,
    estimatedBytes: null,
    archived: false,
    ...extra,
  };
}

describe("parseFactoryStorageScan", () => {
  it.each([
    { ok: true },
    { ok: true, suggested: null, keep: [] },
    { ok: true, suggested: [], keep: {} },
    { ok: true, suggested: [{ name: "No ID", status: "stopped" }], keep: [] },
  ])("rejects malformed successful responses", (response) => {
    expect(parseFactoryStorageScan(response)).toBeNull();
  });

  it("drops a selection control from a running Factory", () => {
    const scan = parseFactoryStorageScan({
      ok: true,
      suggested: [],
      keep: [
        {
          factoryId: "fac_run",
          name: "Active",
          status: "running",
          selectable: true,
          selected: true,
          cwd: "/repo",
        },
      ],
    });
    expect(scan?.keep[0]?.selectable).toBe(false);
    expect(scan?.keep[0]?.selected).toBe(false);
  });
});

describe("parseFactoryDiskUsage", () => {
  it("keeps an incomplete total empty", () => {
    const usage = parseFactoryDiskUsage({
      factoryId: "fac_1",
      state: "incomplete",
      estimate: true,
      productBytes: 40,
      worktreeBytes: 0,
      evidenceBytes: null,
      otherBytes: 10,
      totalBytes: null,
    });
    expect(usage?.state).toBe("incomplete");
    expect(usage?.totalBytes).toBeNull();
    expect(formatDiskBytes(40)).toBe("40 B");
  });
});

describe("storageReviewLines", () => {
  it("lists only selected cleanup candidates", () => {
    const lines = storageReviewLines([
      row({ factoryId: "fac_old", cwd: "/factories/atlas" }),
      row({
        factoryId: "fac_new",
        name: "Recent",
        selected: false,
        cwd: "/factories/recent",
      }),
    ]);
    expect(lines).toEqual([{ factoryId: "fac_old", line: "Atlas — /factories/atlas" }]);
  });
});

describe("parseFactoryArchive", () => {
  it("keeps completed and untouched ids and drops a failed archive", () => {
    expect(
      parseFactoryArchive({
        ok: true,
        completed: ["fac_old"],
        untouched: [{ factoryId: "fac_live", reason: "not_selectable" }],
      }),
    ).toEqual({ completed: ["fac_old"], untouched: ["fac_live"] });
    expect(parseFactoryArchive({ ok: false, completed: [], untouched: [] })).toBeNull();
  });
});

describe("storageReviewSummary", () => {
  it("withholds counts and bytes when any selected Factory has not reported them", () => {
    const summary = storageReviewSummary({
      rows: [
        row({ factoryId: "fac_old", agentCount: 2, workspaceCount: 1, estimatedBytes: 100 }),
        row({ factoryId: "fac_next", name: "Invoice", cwd: "/factories/invoice" }),
      ],
      usageById: {},
    });
    expect(summary.factoryCount).toBe(2);
    expect(summary.agentCount).toBeNull();
    expect(summary.workspaceCount).toBeNull();
    expect(summary.bytes).toBeNull();
    expect(summary.archived).toBe(false);
    expect(summary.directories).toEqual([
      { factoryId: "fac_old", cwd: "/factories/atlas" },
      { factoryId: "fac_next", cwd: "/factories/invoice" },
    ]);
  });

  it("uses a measured total when every selected Factory has one", () => {
    const summary = storageReviewSummary({
      rows: [row({ factoryId: "fac_old", archived: true, estimatedBytes: 10 })],
      usageById: {
        fac_old: {
          factoryId: "fac_old",
          state: "ready",
          estimate: false,
          totalBytes: 2048,
          productBytes: 2048,
          worktreeBytes: 0,
          evidenceBytes: 0,
          otherBytes: 0,
        },
      },
    });
    expect(summary.bytes).toBe(2048);
    expect(summary.bytesAreEstimate).toBe(false);
    expect(summary.archived).toBe(true);
  });
});

describe("keepStorageSelection", () => {
  it("keeps a user selection that a later scan would not preselect", () => {
    const next = keepStorageSelection(
      {
        suggested: [row({ factoryId: "fac_recent", selected: true })],
        keep: [],
      },
      {
        suggested: [row({ factoryId: "fac_recent", selected: false, archived: true })],
        keep: [
          row({ factoryId: "fac_live", status: "running", selectable: false, selected: false }),
        ],
      },
    );
    expect(next.suggested[0]?.selected).toBe(true);
    expect(next.suggested[0]?.archived).toBe(true);
    expect(next.keep[0]?.selected).toBe(false);
  });
});

describe("selectStorageReviewAvailability", () => {
  const selected = row({ factoryId: "fac_selected" });
  const unselected = row({ factoryId: "fac_unselected", selected: false });
  const locked = row({ factoryId: "fac_locked", selectable: false, selected: false });
  const cases = [
    { name: "initial load", status: "loading", rows: [selected], reason: "loading" },
    { name: "refresh", status: "refreshing", rows: [selected], reason: "refreshing" },
    { name: "disconnected host", status: "offline", rows: [selected], reason: "offline" },
    { name: "failed scan", status: "failed", rows: [selected], reason: "failed" },
    { name: "empty scan", status: "ready", rows: [], reason: "empty" },
    { name: "only locked rows", status: "ready", rows: [locked], reason: "noSelectable" },
    { name: "nothing selected", status: "ready", rows: [unselected], reason: "noneSelected" },
    { name: "selected row", status: "ready", rows: [selected], reason: null },
  ] as const;

  it.each(cases)("reports $name", ({ status, rows, reason }) => {
    expect(
      selectStorageReviewAvailability({
        status,
        scan: { suggested: [...rows], keep: [] },
      }),
    ).toEqual({ enabled: reason === null, reason });
  });
});
