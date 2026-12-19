import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

function chromeBinary(): string | null {
  const candidates =
    process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium"];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Paints the proposed change under the captured page so After is not a copy of Before. */
export function paintDesignAfter(
  root: string,
  id: string,
  before: string | null,
  optionId: string,
  detail: string,
): string | null {
  const binary = chromeBinary();
  if (!binary || !before || !existsSync(before)) return null;
  const dir = path.join(root, id, "design");
  mkdirSync(dir, { recursive: true });
  const html = path.join(dir, `${optionId}.html`);
  const png = path.join(dir, `${optionId}.png`);
  const picture = escapeHtml(before);
  writeFileSync(
    html,
    `<!doctype html><html><body style="margin:0;background:#fff;font:16px sans-serif;color:#111">
<img src="file://${picture}" style="width:100%;height:180px;object-fit:cover;object-position:top">
<p style="margin:12px 16px">${escapeHtml(detail)}</p>
</body></html>`,
  );
  try {
    execFileSync(
      binary,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        `--screenshot=${png}`,
        "--window-size=420,280",
        `file://${html}`,
      ],
      { timeout: 20_000, stdio: "ignore" },
    );
  } catch {
    return null;
  }
  return existsSync(png) ? png : null;
}
