import { createHash } from "node:crypto";
import { existsSync } from "node:fs";

import { writeRunFile } from "./store.js";

export interface SeenFeatures {
  nav: boolean;
  email: boolean;
  images: number;
  links: number;
  iframes: string[];
}

export interface VisualCapture {
  html: string;
  css: string;
  sheetHrefs: string[];
  images: string[];
  features: SeenFeatures;
  bg: string;
  color: string;
  font: string;
}

export interface VisualPage {
  name: string;
  url: string;
  html: string;
  css: string;
  features: SeenFeatures;
}

/** Paint each node with the styles the browser already computed. */
export const CAPTURE_VISUAL = `(() => {
  const props = ["display","position","top","left","right","bottom","width","height","maxWidth","minHeight","margin","padding","color","backgroundColor","backgroundImage","backgroundSize","backgroundPosition","backgroundRepeat","fontFamily","fontSize","fontWeight","fontStyle","lineHeight","letterSpacing","textAlign","textDecoration","border","borderRadius","boxShadow","opacity","overflow","flexDirection","flexWrap","justifyContent","alignItems","gap","gridTemplateColumns","objectFit","objectPosition","whiteSpace"];
  const abs = (value) => { try { return new URL(value, location.href).href; } catch { return value; } };
  const sheets = [];
  const hrefs = [];
  for (const sheet of document.styleSheets) {
    try { sheets.push([...sheet.cssRules].map((rule) => rule.cssText).join("\\n")); }
    catch { if (sheet.href) hrefs.push(sheet.href); }
  }
  const source = document.body;
  const clone = source.cloneNode(true);
  clone.querySelectorAll("script,noscript").forEach((node) => node.remove());
  clone.querySelectorAll("form").forEach((form) => form.setAttribute("onsubmit", "return false"));
  const paint = (from, to) => {
    if (!from || !to || from.nodeType !== 1) return;
    const style = getComputedStyle(from);
    to.setAttribute("style", props.map((prop) => prop.replace(/[A-Z]/g, (ch) => "-" + ch.toLowerCase()) + ":" + style[prop]).join(";"));
    const left = [...from.children];
    const right = [...to.children];
    for (let i = 0; i < left.length; i += 1) paint(left[i], right[i]);
  };
  paint(source, clone);
  const images = [...document.querySelectorAll("img[src]")].map((img) => abs(img.currentSrc || img.src));
  return {
    html: clone.innerHTML,
    css: sheets.join("\\n"),
    sheetHrefs: hrefs,
    images,
    features: {
      nav: Boolean(document.querySelector("nav, header a, [role=navigation]")),
      email: Boolean(document.querySelector("input[type=email], input[name*=email i]")),
      images: images.length,
      links: document.querySelectorAll("a[href]").length,
      iframes: [...document.querySelectorAll("iframe[src]")].map((frame) => frame.src).slice(0, 4),
    },
    bg: getComputedStyle(document.body).backgroundColor,
    color: getComputedStyle(document.body).color,
    font: getComputedStyle(document.body).fontFamily,
  };
})()`;

function assetName(url: string): string {
  const hash = createHash("sha1").update(url).digest("hex").slice(0, 12);
  const clean = url.split("?")[0] ?? url;
  const ext = clean.match(/\.(png|jpe?g|gif|webp|svg|woff2?|ttf|otf)$/i)?.[1] ?? "bin";
  return `${hash}.${ext.toLowerCase()}`;
}

async function download(url: string): Promise<Buffer | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return null;
    return Buffer.from(await response.arrayBuffer());
  } catch {
    return null;
  }
}

function urlsInCss(css: string): string[] {
  return [...css.matchAll(/url\((['"]?)(.*?)\1\)/g)]
    .map((match) => match[2] ?? "")
    .filter((value) => value.startsWith("http"));
}

/** Save public images and fonts, then point the clone HTML and CSS at those files. */
export async function materializeVisual(
  runId: string,
  pageName: string,
  capture: VisualCapture,
  pageUrl: string,
): Promise<VisualPage> {
  let css = capture.css;
  for (const href of capture.sheetHrefs) {
    const body = await download(href);
    if (body) css += `\n${body.toString("utf8")}`;
  }
  const files = new Map<string, string>();
  const wanted = [...new Set([...capture.images, ...urlsInCss(css)])];
  for (const raw of wanted) {
    let absolute = raw;
    try {
      absolute = new URL(raw, pageUrl).href;
    } catch {
      continue;
    }
    const bytes = await download(absolute);
    if (!bytes) continue;
    const file = assetName(absolute);
    writeRunFile(runId, `assets/${file}`, bytes);
    files.set(absolute, file);
    files.set(raw, file);
  }
  let html = capture.html;
  for (const [from, file] of files) {
    const local = `/assets/${file}`;
    html = html.replaceAll(from, local);
    css = css.replaceAll(from, local);
    try {
      const parsed = new URL(from, pageUrl);
      const pathName = parsed.pathname;
      if (pathName && pathName !== "/") {
        html = html.replaceAll(`"${pathName}"`, `"${local}"`);
        html = html.replaceAll(`'${pathName}'`, `'${local}'`);
        html = html.replaceAll(`"${pathName}${parsed.search}"`, `"${local}"`);
        css = css.replaceAll(pathName, local);
      }
    } catch {
      // The source was not a URL. The absolute replace already ran.
    }
  }
  const wrapped = `<div class="clone-page" style="background:${capture.bg};color:${capture.color};font-family:${capture.font}">${html}</div>`;
  writeRunFile(runId, `captured/${pageName}.html`, wrapped);
  writeRunFile(runId, `captured/${pageName}.css`, css);
  return { name: pageName, url: pageUrl, html: wrapped, css, features: capture.features };
}

export function assetPath(runRoot: string, file: string): string | null {
  if (!/^[a-f0-9]+\.[a-z0-9]+$/i.test(file)) return null;
  const full = `${runRoot}/assets/${file}`;
  return existsSync(full) ? full : null;
}
