import { beforeEach, describe, expect, test } from "vitest";
import { useWorkspaceDraftSubmissionStore } from "./workspace-draft-submission-store";

describe("one-shot workspace report submission", () => {
  const scope = { serverId: "host-a", workspaceId: "project-a", draftId: "report-a" };
  beforeEach(() => {
    useWorkspaceDraftSubmissionStore.setState({ pendingByDraftId: {}, setupByDraftId: {} });
  });

  test("another host or workspace cannot consume the report action", () => {
    const store = useWorkspaceDraftSubmissionStore.getState();
    store.setPending({
      ...scope,
      text: "Report current project progress",
      attachments: [],
      clientMessageId: "report-message-a",
      timestamp: 1,
      useComposerSettings: true,
    });
    expect(store.consumePending({ ...scope, serverId: "host-b" })).toBeNull();
    expect(store.consumePending({ ...scope, workspaceId: "project-b" })).toBeNull();
    expect(store.consumePending(scope)).toMatchObject({ ...scope, useComposerSettings: true });
  });

  test("consuming before submission prevents a rerender or reopened tab from submitting twice", () => {
    const store = useWorkspaceDraftSubmissionStore.getState();
    store.setPending({
      ...scope,
      text: "Report current project progress",
      attachments: [],
      clientMessageId: "report-message-a",
      timestamp: 1,
      useComposerSettings: true,
    });
    expect(store.consumePending(scope)).not.toBeNull();
    expect(store.consumePending(scope)).toBeNull();
    expect(useWorkspaceDraftSubmissionStore.getState().pendingByDraftId).toEqual({});
  });
});
