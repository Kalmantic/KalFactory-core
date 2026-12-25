import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { CapturedPage, CloneCompare, DesignChange, SiteBrowser } from "./model.js";
import { pixelDelta } from "./pixels.js";
import type { CloneServer } from "./serve.js";

export interface VerifyResult {
  passed: boolean;
  report: string;
  compares: CloneCompare[];
}

function missingPieces(html: string, pages: CapturedPage[], design: DesignChange): string[] {
  const missing: string[] = [];
  if (!html.includes('data-change="1"') || !html.includes(design.detail)) {
    missing.push("the design change");
  }
  for (const page of pages) {
    for (const heading of page.headings) {
      if (heading && !html.includes(heading)) missing.push(heading);
    }
  }
  return missing;
}

function saveCloneShot(root: string, id: string, name: string, bytes: Buffer): string {
  const dir = path.join(root, id, "clone");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.png`);
  writeFileSync(file, bytes);
  return file;
}

/** Functional checks gate the line. The pixel delta is recorded beside them. */
export async function verifyClone(input: {
  root: string;
  id: string;
  pages: CapturedPage[];
  design: DesignChange;
  server: CloneServer;
  browser: SiteBrowser;
  originals: ReadonlyMap<string, Buffer>;
}): Promise<VerifyResult> {
  const health = await fetch(`${input.server.url}/health`);
  const page = await fetch(input.server.url);
  const html = await page.text();
  const missing = missingPieces(html, input.pages, input.design);
  if (!health.ok) missing.push("/health");
  const shot = await input.browser.screenshot(input.server.url);
  const cloneFile = shot ? saveCloneShot(input.root, input.id, "page", shot) : "";
  const compares = input.pages.map((captured) => {
    const original = captured.screenshot ? input.originals.get(captured.screenshot) : undefined;
    const delta = original && shot ? pixelDelta(original, shot) : null;
    return {
      name: captured.name,
      original: captured.screenshot ?? "",
      clone: cloneFile,
      delta,
    };
  });
  if (missing.length > 0) {
    return { passed: false, report: `Still missing ${missing.join(", ")}.`, compares };
  }
  return {
    passed: true,
    report: "The local pages include the captured headings and the one change.",
    compares,
  };
}
