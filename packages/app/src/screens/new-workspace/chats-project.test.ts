import { describe, expect, it, vi } from "vitest";
import { ensureChatsProject } from "./chats-project";
import { modeForSelectedProvider } from "@/hooks/use-agent-form-state";

const now = new Date(2026, 10, 16, 0, 8);
const made = {
  projectId: "p1",
  projectRootPath: "/Users/test/Projects/Chat-16-Nov-2026-12-08-AM",
  projectDisplayName: "Chat-16-Nov-2026-12-08-AM",
  projectCustomName: null,
  projectKind: "non_git" as const,
};

describe("automatic start-chat folders", () => {
  it("creates a timestamped default folder without asking the user for a project", async () => {
    const client = {
      createProjectDirectory: vi.fn(async () => ({
        directoryPath: made.projectRootPath,
        project: made,
        error: null,
        errorCode: null,
      })),
    };
    await expect(ensureChatsProject(client, now)).resolves.toBe(made);
    expect(client.createProjectDirectory).toHaveBeenCalledWith({
      parentPath: "~/Projects",
      name: "Chat-16-Nov-2026-12-08-AM",
    });
  });

  it("keeps a readable PM suffix and a filesystem-safe name", async () => {
    const client = {
      createProjectDirectory: vi.fn(async () => ({
        directoryPath: made.projectRootPath,
        project: made,
        error: null,
        errorCode: null,
      })),
    };
    await ensureChatsProject(client, new Date(2026, 10, 16, 12, 8));
    expect(client.createProjectDirectory).toHaveBeenCalledWith({
      parentPath: "~/Projects",
      name: "Chat-16-Nov-2026-12-08-PM",
    });
  });

  it("creates a different folder for a same-minute collision instead of sharing existing work", async () => {
    const client = {
      createProjectDirectory: vi
        .fn()
        .mockResolvedValueOnce({
          directoryPath: made.projectRootPath,
          project: null,
          error: "Already exists",
          errorCode: "directory_exists",
        })
        .mockResolvedValueOnce({
          directoryPath: made.projectRootPath,
          project: made,
          error: null,
          errorCode: null,
        }),
    };
    await expect(ensureChatsProject(client, now)).resolves.toBe(made);
    expect(client.createProjectDirectory).toHaveBeenNthCalledWith(2, {
      parentPath: "~/Projects",
      name: "Chat-2-16-Nov-2026-12-08-AM",
    });
  });

  it("reports a real folder error so the message can be retried or another folder selected", async () => {
    const client = {
      createProjectDirectory: vi.fn(async () => ({
        directoryPath: null,
        project: null,
        error: "Permission denied creating project folder",
        errorCode: "permission_denied",
      })),
    };
    await expect(ensureChatsProject(client, now)).rejects.toThrow("Permission denied");
  });
});

describe("the mode a new agent starts in", () => {
  const modes = [{ id: "auto", label: "Auto" }] as Parameters<
    typeof modeForSelectedProvider
  >[0]["modeOptions"];
  it("drops a mode the selected provider does not offer", () => {
    expect(modeForSelectedProvider({ modeId: "auto", modesKnown: true, modeOptions: [] })).toBe("");
  });
  it("keeps it when offered, and while the provider's modes are still loading", () => {
    expect(modeForSelectedProvider({ modeId: "auto", modesKnown: true, modeOptions: modes })).toBe(
      "auto",
    );
    expect(modeForSelectedProvider({ modeId: "auto", modesKnown: false, modeOptions: [] })).toBe(
      "auto",
    );
  });
});
