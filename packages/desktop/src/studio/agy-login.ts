import { spawn, type ChildProcess } from "node:child_process";

import { binaryFor } from "./detect.js";

let child: ChildProcess | null = null;
let loginUrl: string | null = null;

function takeUrl(chunk: string): void {
  const match = chunk.match(/https:\/\/accounts\.google\.com\/\S+/);
  if (match) loginUrl = match[0];
}

/** Starts `agy login` and keeps the Google URL for the side browser. */
export function startAgyLogin(): { url: string | null } {
  const binary = binaryFor("agy");
  if (!binary) return { url: null };
  if (child && !child.killed) return { url: loginUrl };
  loginUrl = null;
  child = spawn(binary, ["login"], { stdio: ["pipe", "pipe", "pipe"] });
  child.stdout?.on("data", (chunk: Buffer) => takeUrl(chunk.toString("utf8")));
  child.stderr?.on("data", (chunk: Buffer) => takeUrl(chunk.toString("utf8")));
  child.on("exit", () => {
    child = null;
  });
  return { url: loginUrl };
}

export function agyLoginUrl(): string | null {
  return loginUrl;
}
