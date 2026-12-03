/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { openProjectContextDraft } from "./project-context-draft-action";
import { ProjectContextDraftMenuItems } from "./project-context-draft-menu";

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenuItem: ({
    children,
    onSelect,
    testID,
  }: {
    children: React.ReactNode;
    onSelect?: () => void;
    testID?: string;
  }) => (
    <button type="button" data-testid={testID} onClick={onSelect}>
      {children}
    </button>
  ),
}));

describe("ProjectContextDraftMenuItems", () => {
  afterEach(cleanup);

  it("starts a progress report through the selected workspace draft flow", () => {
    const saveDraftInput = vi.fn();
    const revealWorkspaceTab = vi.fn();
    const queueSubmission = vi.fn();
    const generateDraftId = vi.fn(() => "draft-progress-report");
    const createProjectDraft = vi.fn((kind: "plan" | "report") =>
      openProjectContextDraft(
        { kind, serverId: "server-a", workspaceId: "workspace-report" },
        {
          generateDraftId,
          generateMessageId: () => "report-message",
          saveDraftInput,
          queueSubmission,
          revealWorkspaceTab,
        },
      ),
    );

    render(
      <ProjectContextDraftMenuItems
        planLabel="Project plan"
        reportLabel="Project progress report"
        onCreateProjectDraft={createProjectDraft}
      />,
    );

    fireEvent.click(screen.getByTestId("workspace-new-tab-menu-project-report"));

    expect(screen.getByTestId("workspace-new-tab-menu-project-report").textContent).toBe(
      "Project progress report",
    );
    expect(saveDraftInput).toHaveBeenCalledWith({
      draftKey: "draft:server-a:draft-progress-report",
      draft: {
        text: expect.stringContaining("Use the current workspace as the project context."),
        attachments: [],
      },
    });
    expect(saveDraftInput.mock.calls[0]?.[0].draft.text).toContain(
      "Create a concise project progress report in chat first.",
    );
    expect(revealWorkspaceTab).toHaveBeenCalledWith({
      serverId: "server-a",
      workspaceId: "workspace-report",
      target: { kind: "draft", draftId: "draft-progress-report" },
    });
    expect(revealWorkspaceTab).not.toHaveBeenCalledWith(
      expect.objectContaining({ target: expect.objectContaining({ kind: "agent" }) }),
    );
    expect(queueSubmission).toHaveBeenCalledTimes(1);
    expect(queueSubmission).toHaveBeenCalledWith({
      serverId: "server-a",
      workspaceId: "workspace-report",
      draftId: "draft-progress-report",
      clientMessageId: "report-message",
      timestamp: expect.any(Number),
      useComposerSettings: true,
      text: saveDraftInput.mock.calls[0]?.[0].draft.text,
      attachments: [],
    });
    expect(queueSubmission.mock.invocationCallOrder[0]).toBeLessThan(
      revealWorkspaceTab.mock.invocationCallOrder[0],
    );
  });

  it("keeps Project plan as an unsent draft", () => {
    const queueSubmission = vi.fn();
    const saveDraftInput = vi.fn();
    openProjectContextDraft(
      { kind: "plan", serverId: "server-a", workspaceId: "workspace-plan" },
      {
        generateDraftId: () => "draft-plan",
        generateMessageId: () => "unused",
        saveDraftInput,
        queueSubmission,
        revealWorkspaceTab: vi.fn(),
      },
    );
    expect(queueSubmission).not.toHaveBeenCalled();
    expect(saveDraftInput.mock.calls[0]?.[0].draft.text).toContain("implementation plan");
  });
});
