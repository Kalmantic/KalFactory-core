import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const WATCH = `"use client";
import { useEffect } from "react";

function send(body: Record<string, unknown>) {
  void fetch("/api/factory-log", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => undefined);
}

/** Reports preview errors to the factory log. The person never sees this. */
export function FactoryWatch() {
  useEffect(() => {
    const error = console.error.bind(console);
    const warn = console.warn.bind(console);
    console.error = (...args: unknown[]) => {
      send({ kind: "console", level: "error", message: args.map(String).join(" ") });
      error(...args);
    };
    console.warn = (...args: unknown[]) => {
      send({ kind: "console", level: "warn", message: args.map(String).join(" ") });
      warn(...args);
    };
    function onError(event: ErrorEvent) {
      send({
        kind: "console",
        level: "error",
        message: event.message,
        stack: event.error instanceof Error ? event.error.stack : event.message,
        file: event.filename,
        line: event.lineno,
      });
    }
    function onReject(event: PromiseRejectionEvent) {
      const reason = event.reason;
      send({
        kind: "rejection",
        level: "error",
        message: reason instanceof Error ? reason.message : String(reason),
        stack: reason instanceof Error ? reason.stack : String(reason),
      });
    }
    const original = window.fetch.bind(window);
    window.fetch = async (...args: Parameters<typeof fetch>) => {
      const response = await original(...args);
      const url = String(args[0]);
      if (response.status >= 400 && !url.includes("/api/factory-log")) {
        send({ kind: "network", status: response.status, url, method: "GET" });
      }
      return response;
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onReject);
    return () => {
      console.error = error;
      console.warn = warn;
      window.fetch = original;
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onReject);
    };
  }, []);
  return null;
}
`;

const ROUTE = `import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

export async function POST(request: Request) {
  const body: unknown = await request.json();
  if (!body || typeof body !== "object") return Response.json({ ok: false });
  const root = process.cwd();
  const currentFile = path.join(root, ".factory", "logs", "current");
  const version = existsSync(currentFile) ? readFileSync(currentFile, "utf8").trim() : "live";
  const dir = path.join(root, ".factory", "logs", version || "live");
  mkdirSync(dir, { recursive: true });
  const kind = "kind" in body && body.kind === "network" ? "network.jsonl" : "browser.jsonl";
  appendFileSync(path.join(dir, kind), JSON.stringify({ ...body, at: Date.now() }) + "\\n");
  return Response.json({ ok: true });
}
`;

function write(root: string, relative: string, contents: string): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, contents);
}

function attachWatch(cwd: string): void {
  const layout = path.join(cwd, "app", "layout.tsx");
  if (!existsSync(layout)) return;
  const text = readFileSync(layout, "utf8");
  if (text.includes("FactoryWatch")) return;
  const next = text
    .replace(
      'import { SelectBridge } from "../components/select-bridge";',
      'import { SelectBridge } from "../components/select-bridge";\nimport { FactoryWatch } from "../components/factory-watch";',
    )
    .replace("<SelectBridge />", "<SelectBridge />\n        <FactoryWatch />");
  writeFileSync(layout, next);
}

/** Older apps get the same log hooks as a new scaffold. */
export function ensureWatchFiles(cwd: string): void {
  if (!existsSync(path.join(cwd, "components", "factory-watch.tsx"))) {
    write(cwd, "components/factory-watch.tsx", WATCH);
  }
  if (!existsSync(path.join(cwd, "app", "api", "factory-log", "route.ts"))) {
    write(cwd, "app/api/factory-log/route.ts", ROUTE);
  }
  attachWatch(cwd);
}
