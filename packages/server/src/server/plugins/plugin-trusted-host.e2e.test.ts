import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestopenKalsDaemon } from "../test-utils/openkals-daemon.js";
test("per-invocation handler contexts retain the same frozen daemon-owned host", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "plugin-trusted-host-"));
  await writeFile(
    path.join(directory, "openkals-plugin.json"),
    JSON.stringify({ id: "trusted-host" }),
  );
  await writeFile(
    path.join(directory, "index.ts"),
    `import {defineRpc,type PluginContext,type PluginHandlerContext} from "@openkals/plugin";import {z} from "zod";
const inspect=defineRpc({name:"inspect",input:z.object({}),output:z.object({serverId:z.string(),home:z.string(),pluginId:z.string(),installationId:z.string(),packagedRuntime:z.null(),frozen:z.boolean(),sameHost:z.boolean()})});
let first:PluginHandlerContext|undefined;
export default function contribute(plugin:PluginContext){plugin.handle(inspect,(_,context)=>{const sameHost=!first||first.host===context.host;first=context;if(!context.host)throw Error("host unavailable");return {...context.host,packagedRuntime:null,frozen:Object.isFrozen(context)&&Object.isFrozen(context.host),sameHost};});return ()=>undefined;}`,
  );
  const daemon = await createTestopenKalsDaemon();
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "1.2.95",
  });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);
    const a = await client.invokePluginRpc("trusted-host", "inspect", {});
    const b = await client.invokePluginRpc("trusted-host", "inspect", {});
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      serverId: client.getLastServerInfoMessage()?.serverId,
      home: daemon.openkalsHome,
      pluginId: "trusted-host",
      installationId: "trusted-host",
      packagedRuntime: null,
      frozen: true,
      sameHost: true,
    });
  } finally {
    await client.close();
    await daemon.close();
    await rm(directory, { recursive: true, force: true });
  }
});
