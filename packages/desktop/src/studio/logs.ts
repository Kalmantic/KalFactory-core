import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export function factoryLogsDir(cwd: string): string {
  return path.join(cwd, ".factory", "logs");
}

export function versionLogsDir(cwd: string, version: string): string {
  return path.join(factoryLogsDir(cwd), version);
}

function currentPath(cwd: string): string {
  return path.join(factoryLogsDir(cwd), "current");
}

/** The running version owns the log folder the preview writes into. */
export function setLogVersion(cwd: string, version: string): void {
  mkdirSync(versionLogsDir(cwd, version), { recursive: true });
  writeFileSync(currentPath(cwd), `${version}\n`);
}

export function readLogVersion(cwd: string): string {
  if (!existsSync(currentPath(cwd))) return "live";
  return readFileSync(currentPath(cwd), "utf8").trim() || "live";
}

export function appendVersionLog(cwd: string, version: string, name: string, line: string): void {
  const dir = versionLogsDir(cwd, version);
  mkdirSync(dir, { recursive: true });
  const text = line.endsWith("\n") ? line : `${line}\n`;
  appendFileSync(path.join(dir, name), text);
}

export function readVersionLog(cwd: string, version: string, name: string): string {
  const file = path.join(versionLogsDir(cwd, version), name);
  if (!existsSync(file)) return "";
  return readFileSync(file, "utf8");
}

export function serverLogPath(cwd: string, version: string): string {
  mkdirSync(versionLogsDir(cwd, version), { recursive: true });
  return path.join(versionLogsDir(cwd, version), "server.log");
}

/** KalFactory's own log. The Mac path is the one the product names. */
export function mainLogPath(): string {
  const mac = path.join(homedir(), "Library", "Logs", "KalFactory", "main.log");
  if (existsSync(mac)) return mac;
  const linux = path.join(homedir(), ".config", "KalFactory", "logs", "main.log");
  if (existsSync(linux)) return linux;
  return mac;
}

export function copyMainLog(cwd: string, version: string): void {
  const source = mainLogPath();
  if (!existsSync(source)) {
    appendVersionLog(cwd, version, "main.log", "");
    return;
  }
  const text = readFileSync(source, "utf8");
  const lines = text.split("\n");
  const tail = lines.slice(Math.max(0, lines.length - 200)).join("\n");
  writeFileSync(
    path.join(versionLogsDir(cwd, version), "main.log"),
    tail.endsWith("\n") ? tail : `${tail}\n`,
  );
}
