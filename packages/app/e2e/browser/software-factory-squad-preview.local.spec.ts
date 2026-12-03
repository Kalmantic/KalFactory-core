import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { DaemonClient } from "@openkals/client/internal/daemon-client";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { daemonWsRoutePattern } from "../support/helpers/daemon-port";
import { getServerId } from "../support/helpers/server-id";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { connectSeedClient, seedWorkspace } from "../support/helpers/seed-client";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";

interface TemplateCatalog {
  ok: boolean;
  templates: Array<{ template: Record<string, unknown> }>;
}
interface TemplateSave {
  ok: boolean;
  template: { id: string; name: string } | null;
}
interface Preview {
  ok: boolean;
  message?: string;
  template?: { id: string; name: string };
}

function sessionMessage(raw: string | Buffer): Record<string, unknown> | null {
  try {
    const envelope = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8")) as {
      type?: unknown;
      message?: unknown;
    };
    return envelope.type === "session" && envelope.message && typeof envelope.message === "object"
      ? (envelope.message as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

test("a saved squad opens a host and project scoped read-only preview", async ({ page }) => {
  test.setTimeout(120_000);
  const pluginRoot = path.resolve(process.cwd(), "../../..", "Software-Factory-Plugins");
  const workspace = await seedWorkspace({ repoPrefix: "factory-squad-preview-" });
  const primaryClient = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const secondaryDaemon = await startIsolatedHostDaemon("srv_e2e_squad_preview_secondary");
  const secondaryClient = await connectSeedClient({ port: secondaryDaemon.port });
  const primaryRuntimeClient = primaryClient as unknown as DaemonClient;
  const secondaryRuntimeClient = secondaryClient as unknown as DaemonClient;
  const calls: Array<{ method: string; input: unknown; requestId: string }> = [];
  const outputs: Array<{ requestId: string; output: unknown }> = [];
  const repoStatusBefore = execFileSync("git", ["status", "--porcelain"], {
    cwd: workspace.repoPath,
    encoding: "utf8",
  });
  const factoryStateBefore = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: workspace.repoPath,
    encoding: "utf8",
  }).trim();
  const factoriesRoot = path.join(factoryStateBefore, "openkals", "factories");
  const factoriesRootExistedBefore = existsSync(factoriesRoot);

  try {
    await primaryRuntimeClient.patchDaemonConfig({ pluginsEnabled: true });
    await primaryRuntimeClient.installDirectoryPlugin(pluginRoot, "software-factory");

    const primaryCatalog = (await primaryRuntimeClient.invokePluginRpc(
      "software-factory",
      "factory.template.list",
      {},
    )) as TemplateCatalog;
    const builtin = primaryCatalog.templates.find(
      ({ template }) => template.id === "app-maker-checker.v1",
    )?.template;
    if (!builtin) throw new Error("Built-in app template is unavailable");
    const template = structuredClone(builtin);
    Object.assign(template, {
      id: `preview-${randomUUID().replaceAll("-", "").slice(0, 12)}.v1`,
      revision: 0,
      name: "Project scoped squad preview",
      origin: { kind: "user", basedOn: "app-maker-checker.v1" },
      projectScope: { projectId: workspace.projectId },
    });
    const saved = (await primaryRuntimeClient.invokePluginRpc(
      "software-factory",
      "factory.template.save",
      {
        template,
      },
    )) as TemplateSave;
    if (!saved.ok || !saved.template) throw new Error("Could not seed the saved squad fixture");
    const directPreview = (await primaryRuntimeClient.invokePluginRpc(
      "software-factory",
      "factory.squad.preview",
      { workspaceId: workspace.workspaceId, templateId: saved.template.id },
    )) as Preview;
    expect(directPreview.ok).toBe(true);

    await secondaryRuntimeClient.patchDaemonConfig({ pluginsEnabled: true });
    await secondaryRuntimeClient.installDirectoryPlugin(pluginRoot, "software-factory");
    const otherWorkspaceResult = await secondaryClient.createWorkspace({
      source: { kind: "directory", path: workspace.repoPath },
    });
    if (!otherWorkspaceResult.workspace)
      throw new Error("Could not open the second host workspace");
    const secondaryCatalog = (await secondaryRuntimeClient.invokePluginRpc(
      "software-factory",
      "factory.template.list",
      {},
    )) as TemplateCatalog;
    expect(
      secondaryCatalog.templates.some(({ template: item }) => item.id === saved.template?.id),
    ).toBe(false);
    const crossHostPreview = (await secondaryRuntimeClient.invokePluginRpc(
      "software-factory",
      "factory.squad.preview",
      { workspaceId: otherWorkspaceResult.workspace.id, templateId: saved.template.id },
    )) as Preview;
    expect(crossHostPreview.ok).toBe(false);

    await page.routeWebSocket(daemonWsRoutePattern(), (browserSocket) => {
      const server = browserSocket.connectToServer();
      browserSocket.onMessage((raw) => {
        const message = sessionMessage(raw);
        if (
          message?.type === "plugin.rpc.invoke.request" &&
          message.pluginId === "software-factory" &&
          typeof message.method === "string" &&
          typeof message.requestId === "string"
        ) {
          calls.push({
            method: message.method,
            input: message.input,
            requestId: message.requestId,
          });
        }
        server.send(raw);
      });
      server.onMessage((raw) => {
        const message = sessionMessage(raw);
        const payload = message?.payload as Record<string, unknown> | undefined;
        if (
          message?.type === "plugin.rpc.invoke.response" &&
          typeof payload?.requestId === "string"
        ) {
          outputs.push({ requestId: payload.requestId, output: payload.output });
        }
        browserSocket.send(raw);
      });
    });
    await gotoAppShell(page);

    const project = page.getByRole("group", { name: workspace.projectDisplayName });
    await expect(project).toBeVisible({ timeout: 30_000 });
    const savedSquad = page.getByTestId(
      `sidebar-project-saved-squad-${getServerId()}-${saved.template.id}`,
    );
    await expect(savedSquad).toBeVisible({ timeout: 30_000 });
    await savedSquad.click();
    await expect
      .poll(() => calls.some(({ method }) => method === "factory.squad.preview"))
      .toBe(true);
    const previewCall = calls.find(({ method }) => method === "factory.squad.preview");
    await expect
      .poll(() => outputs.some(({ requestId }) => requestId === previewCall?.requestId))
      .toBe(true);
    const previewOutput = outputs.find(
      ({ requestId }) => requestId === previewCall?.requestId,
    )?.output;
    expect(previewOutput).toMatchObject({ ok: true, template: { id: saved.template.id } });
    await expect(page.getByText("Factory floor · Saved squad")).toBeVisible();
    await expect(
      page
        .getByTestId(`workspace-deck-entry-${getServerId()}:${workspace.workspaceId}`)
        .getByText("Project scoped squad preview"),
    ).toBeVisible();
    await expect(
      page.getByText("This is a read-only preview. Opening it does not start a run."),
    ).toBeVisible();
    await expect(page.getByText("Plan a run")).toBeVisible();
    expect(
      calls.filter(({ method }) =>
        ["factory.prepare", "factory.launch", "factory.start", "factory.run"].includes(method),
      ),
    ).toEqual([]);

    expect(
      execFileSync("git", ["status", "--porcelain"], {
        cwd: workspace.repoPath,
        encoding: "utf8",
      }),
    ).toBe(repoStatusBefore);
    expect(
      execFileSync("git", ["rev-parse", "--git-common-dir"], {
        cwd: workspace.repoPath,
        encoding: "utf8",
      }).trim(),
    ).toBe(factoryStateBefore);
    expect(existsSync(factoriesRoot)).toBe(factoriesRootExistedBefore);
  } finally {
    await secondaryClient.close().catch(() => undefined);
    await secondaryDaemon.close().catch(() => undefined);
    await primaryClient.removePlugin("software-factory").catch(() => undefined);
    await primaryClient.close().catch(() => undefined);
    await workspace.cleanup();
  }
});
