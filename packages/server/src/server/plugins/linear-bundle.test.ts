import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "@babel/parser";
import * as React from "react";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactQuery from "@tanstack/react-query";
import * as Zod from "zod";
import { afterAll, describe, expect, it } from "vitest";
import { stop } from "esbuild";
import * as PluginClient from "../../../../plugin/src/index.js";
import * as PluginServer from "../../../../plugin/src/server.js";
import {
  createPluginContext,
  type PluginRegistrationCollector,
} from "../../../../plugin/src/host.js";
import { compilePlugin } from "./compiler.js";

const repositoryRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
const runtimeFiles = [
  "contracts.shared.ts",
  "credentials.server.ts",
  "index.tsx",
  "linear-client.server.ts",
  "openkals-plugin.json",
  "setup.client.tsx",
];
const nodeRequire = createRequire(import.meta.url);

interface StageModule {
  linearRuntimeFiles: readonly string[];
  stageBundledLinearPlugin(input: { sourceRoot: string; destinationRoot: string }): unknown;
}

interface AstRecord {
  type?: string;
  [key: string]: unknown;
}

function records(value: unknown, visit: (node: AstRecord) => void): void {
  if (Array.isArray(value)) {
    for (const child of value) records(child, visit);
    return;
  }
  if (value === null || typeof value !== "object") return;
  const node = value as AstRecord;
  visit(node);
  for (const child of Object.values(node)) records(child, visit);
}

function memberName(node: unknown): string | null {
  if (node === null || typeof node !== "object") return null;
  const member = node as AstRecord;
  if (member.type !== "MemberExpression" || member.computed !== false) return null;
  const property = member.property as AstRecord | undefined;
  return property?.type === "Identifier" && typeof property.name === "string"
    ? property.name
    : null;
}

function calledMembers(source: string): string[] {
  const names: string[] = [];
  records(parse(source), (node) => {
    if (node.type !== "CallExpression") return;
    const name = memberName(node.callee);
    if (name) names.push(name);
  });
  return names;
}

function queryDocuments(source: string): string[] {
  const documents: string[] = [];
  records(parse(source), (node) => {
    if (
      node.type === "StringLiteral" &&
      typeof node.value === "string" &&
      /^\s*(?:query|mutation|subscription)\b/u.test(node.value)
    )
      documents.push(node.value);
    if (node.type !== "TemplateElement") return;
    const value = node.value as { cooked?: string } | undefined;
    if (value?.cooked && /^\s*(?:query|mutation|subscription)\b/u.test(value.cooked))
      documents.push(value.cooked);
  });
  return documents;
}

async function collectClientRegistrations(bundle: string): Promise<PluginRegistrationCollector> {
  const collected: PluginRegistrationCollector = {
    surfaces: [],
    sidebarItems: [],
    workspacePanels: [],
    commandCenterItems: [],
    attachmentSources: [],
  };
  const context = createPluginContext({
    addSurface(id, Component) {
      collected.surfaces.push({ id, Component });
    },
    addSidebarItem(item) {
      collected.sidebarItems.push(item);
    },
    addWorkspacePanel(item) {
      collected.workspacePanels.push(item);
    },
    addCommandCenterItem(item) {
      collected.commandCenterItems.push(item);
    },
    addAttachmentSource(item) {
      collected.attachmentSources.push(item);
    },
  });
  expect("handle" in context).toBe(false);
  // These are the actual host-supplied public modules. Components and callbacks are not invoked.
  const modules = new Map<string, unknown>([
    ["react", React],
    ["react/jsx-runtime", ReactJsxRuntime],
    ["react-native", nodeRequire("react-native-web")],
    ["@tanstack/react-query", ReactQuery],
    ["zod", Zod],
    ["@openkals/plugin", PluginClient],
    ["@openkals/plugin/server", PluginServer],
  ]);
  const runtimeRequire = (name: string): unknown => {
    if (!modules.has(name)) throw new Error(`Unexpected client module: ${name}`);
    return modules.get(name);
  };
  const evaluate: (source: string) => unknown = globalThis.eval;
  const factory = evaluate(bundle);
  if (typeof factory !== "function") throw new Error("Compiled client is not a factory");
  const exports: unknown = factory(runtimeRequire);
  if (exports === null || typeof exports !== "object")
    throw new Error("Compiled client exports are not an object");
  const contribute: unknown = Reflect.get(exports, "default");
  if (typeof contribute !== "function") throw new Error("Compiled client has no contribution");
  const cleanup: unknown = contribute(context);
  if (typeof cleanup !== "function") throw new Error("Client contribution has no cleanup");
  expect(await cleanup()).toBeUndefined();
  return collected;
}

afterAll(() => stop());

describe("Linear detached plugin compilation", () => {
  it("stages exact canonical bytes without node_modules and separates backend work from client UI", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-linear-bundle-"));
    try {
      const sourceRoot = path.join(repositoryRoot, "plugins/linear");
      const destinationRoot = path.join(directory, "linear");
      const helperPath = path.join(
        repositoryRoot,
        "packages/desktop/scripts/stage-bundled-linear-plugin.mjs",
      );
      const stage: StageModule = await import(pathToFileURL(helperPath).href);
      expect([...stage.linearRuntimeFiles].sort()).toEqual(runtimeFiles);
      await stage.stageBundledLinearPlugin({ sourceRoot, destinationRoot });
      expect((await readdir(directory)).sort()).toEqual(["linear"]);
      expect((await readdir(destinationRoot)).sort()).toEqual(runtimeFiles);
      for (const name of runtimeFiles)
        expect(await readFile(path.join(destinationRoot, name))).toEqual(
          await readFile(path.join(sourceRoot, name)),
        );
      const manifest: unknown = JSON.parse(
        await readFile(path.join(destinationRoot, "openkals-plugin.json"), "utf8"),
      );
      expect(manifest).toEqual({ id: "linear" });
      const { clientBundle, serverBundle } = await compilePlugin(
        path.join(destinationRoot, "index.tsx"),
      );
      expect(clientBundle).toContain("Attach Linear issue");
      expect(clientBundle).not.toContain("process.env");
      expect(clientBundle).not.toContain("api.linear.app");
      const clientIdentifiers: string[] = [];
      records(parse(clientBundle), (node) => {
        if (node.type === "Identifier" && typeof node.name === "string")
          clientIdentifiers.push(node.name);
      });
      expect(clientIdentifiers).not.toContain("process");
      expect(clientIdentifiers).not.toContain("fetch");
      const registrations = await collectClientRegistrations(clientBundle);
      expect(registrations.surfaces).toHaveLength(1);
      expect(registrations.sidebarItems).toHaveLength(1);
      expect(registrations.commandCenterItems).toHaveLength(1);
      expect(registrations.workspacePanels).toEqual([]);
      expect(registrations.sidebarItems[0]?.surface).toBe(registrations.surfaces[0]?.id);
      expect(registrations.attachmentSources.map((item) => item.search.name)).toEqual([
        "linear.issues.search",
      ]);
      const serverCalls = calledMembers(serverBundle);
      expect(serverCalls.filter((name) => name === "handle")).toHaveLength(3);
      const returnedMembers: string[] = [];
      records(parse(serverBundle), (node) => {
        if (node.type !== "ReturnStatement") return;
        const name = memberName(node.argument);
        if (name) returnedMembers.push(name);
      });
      expect(returnedMembers.filter((name) => name === "dispose")).toHaveLength(1);
      expect(serverCalls).not.toContain("addSurface");
      expect(serverCalls).not.toContain("addAttachmentSource");
      for (const method of [
        "linear.connection.status",
        "linear.connection.check",
        "linear.issues.search",
      ])
        expect(serverBundle).toContain(method);
      const documents = queryDocuments(serverBundle);
      expect(documents.length).toBeGreaterThan(0);
      for (const document of documents) expect(document).toMatch(/^\s*query\b/u);
      expect((await readdir(destinationRoot)).sort()).toEqual(runtimeFiles);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("retains an actual synthetic backend secret in server output but never in client output", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "openkals-linear-secret-boundary-"));
    const syntheticKey = "lin_api_synthetic_compile_only_not_a_real_credential";
    try {
      await writeFile(
        path.join(directory, "secret.server.ts"),
        `export function readSecret() { return ${JSON.stringify(syntheticKey)}; }`,
      );
      await writeFile(
        path.join(directory, "label.client.ts"),
        'export function Label() { return "LINEAR_API_KEY is supplied on the selected host"; }',
      );
      await writeFile(
        path.join(directory, "index.ts"),
        `import type { PluginContext } from "@openkals/plugin";
import { defineRpc } from "@openkals/plugin/server";
import { z } from "zod";
import { readSecret } from "./secret.server";
import { Label } from "./label.client";
const secret = defineRpc({ name: "compile-only-secret", input: z.object({}), output: z.string() });
export default function contribute(plugin: PluginContext) {
  plugin.handle(secret, readSecret);
  plugin.addSurface("setup", Label);
  return () => undefined;
}`,
      );
      const { clientBundle, serverBundle } = await compilePlugin(path.join(directory, "index.ts"));
      expect(serverBundle).toContain(syntheticKey);
      expect(clientBundle).not.toContain(syntheticKey);
      expect(clientBundle).toContain("LINEAR_API_KEY");
      expect(serverBundle).not.toContain("supplied on the selected host");
      expect((await readdir(directory)).sort()).toEqual([
        "index.ts",
        "label.client.ts",
        "secret.server.ts",
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
