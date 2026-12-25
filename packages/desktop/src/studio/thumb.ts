import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

function chromeBinary(): string | null {
  const candidates =
    process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function thumbPath(cwd: string, sha: string): string {
  return path.join(cwd, ".kalfactory", "thumbs", `${sha}.png`);
}

/** Saves a small picture of the running app for the version list. */
export function captureThumb(cwd: string, sha: string, url: string): void {
  const binary = chromeBinary();
  if (!binary) return;
  const file = thumbPath(cwd, sha);
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    execFileSync(
      binary,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        `--screenshot=${file}`,
        "--window-size=420,280",
        url,
      ],
      { timeout: 20_000, stdio: "ignore" },
    );
  } catch {
    // A missing picture does not stop the version.
  }
}

export function readThumb(cwd: string, sha: string): string | null {
  const file = thumbPath(cwd, sha);
  if (!existsSync(file)) return null;
  return `data:image/png;base64,${readFileSync(file).toString("base64")}`;
}
