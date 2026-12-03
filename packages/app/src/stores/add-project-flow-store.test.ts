import { afterEach, describe, expect, it } from "vitest";
import { useAddProjectFlowStore } from "./add-project-flow-store";

const project = {
  projectId: "project-1",
  rootPath: "/work/app",
  displayName: "App",
  projectKind: "git" as const,
};

afterEach(() => useAddProjectFlowStore.getState().close());

describe("plugin project continuation", () => {
  it("returns the selected project without opening a new workspace", async () => {
    const result = useAddProjectFlowStore.getState().select({ preferredHostId: "host-1" });
    const request = useAddProjectFlowStore.getState().request!;
    expect(request.selectionOnly).toBe(true);
    expect(request.preferredHostId).toBe("host-1");
    useAddProjectFlowStore.getState().complete(request.id, "host-1", project);
    await expect(result).resolves.toEqual(project);
    expect(useAddProjectFlowStore.getState().request).toBeNull();
  });

  it("settles cancellation so the launcher can remain on its draft", async () => {
    const result = useAddProjectFlowStore.getState().select({ preferredHostId: "host-1" });
    useAddProjectFlowStore.getState().close();
    await expect(result).resolves.toBeNull();
  });

  it("cancels the replaced picker and ignores its late completion", async () => {
    const first = useAddProjectFlowStore.getState().select({ preferredHostId: "host-1" });
    const firstId = useAddProjectFlowStore.getState().request!.id;
    const second = useAddProjectFlowStore.getState().select({ preferredHostId: "host-2" });
    const secondId = useAddProjectFlowStore.getState().request!.id;
    await expect(first).resolves.toBeNull();
    useAddProjectFlowStore.getState().complete(firstId, "host-1", project);
    expect(useAddProjectFlowStore.getState().request?.id).toBe(secondId);
    useAddProjectFlowStore.getState().complete(secondId, "host-2", project);
    await expect(second).resolves.toEqual(project);
  });

  it("does not hand a project from another host to the plugin", async () => {
    const result = useAddProjectFlowStore.getState().select({ preferredHostId: "host-1" });
    const id = useAddProjectFlowStore.getState().request!.id;
    useAddProjectFlowStore.getState().complete(id, "host-2", project);
    expect(useAddProjectFlowStore.getState().request?.id).toBe(id);
    useAddProjectFlowStore.getState().complete(id, "host-1", project);
    await expect(result).resolves.toEqual(project);
  });

  it("opening the ordinary Add project flow cancels a pending selection", async () => {
    const result = useAddProjectFlowStore.getState().select({ preferredHostId: "host-1" });
    useAddProjectFlowStore.getState().open("host-2");
    await expect(result).resolves.toBeNull();
    expect(useAddProjectFlowStore.getState().request?.selectionOnly).toBeUndefined();
  });
});
