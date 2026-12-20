import type { CapturedPage } from "../clone/model.js";
import type { SeenFeatures } from "./visual.js";

export interface NamedPart {
  name: string;
  kind: "page" | "feature";
  owner: "designer" | "frontend" | "backend";
  reasoning: string;
  lowWeeks: number;
  highWeeks: number;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname.replace(/\/$/, "") || "/";
  } catch {
    return "/";
  }
}

function firstHeading(page: CapturedPage): string {
  return (page.headings[0] ?? "").replace(/\s+/g, " ").trim();
}

/** Name a page by what it is, never by the raw document title. */
export function namePage(page: CapturedPage, index: number): string {
  const path = pathOf(page.url).toLowerCase();
  const heading = firstHeading(page).toLowerCase();
  if (path.includes("for-kids") && path !== "/naval-for-kids") return "Lesson list";
  if (path.includes("naval") || heading.includes("naval")) return "Lesson page";
  if (path === "/" || index === 1) return "About page";
  if (path.includes("about")) return "About page";
  if (path.includes("linkedin") || path.includes("blog") || path.includes("article")) {
    return "Article page";
  }
  if (index === 0) return "Landing page";
  if (heading) return "Article page";
  return "Public page";
}

function pageReason(page: CapturedPage, name: string, features: SeenFeatures): string {
  const bits: string[] = [];
  if (page.headings.length > 0) bits.push(`the heading “${firstHeading(page)}”`);
  if (features.images > 0) bits.push(`${features.images} image${features.images === 1 ? "" : "s"}`);
  if (features.iframes.length > 0) bits.push("an embedded frame");
  if (features.nav) bits.push("site navigation");
  if (features.links > 0) bits.push(`${features.links} links`);
  const seen = bits.length > 0 ? bits.join(", ") : "the public words on the page";
  return `${name} shows ${seen}. A normal team would rebuild that layout, type, and color from the captured page.`;
}

function featureParts(pages: CapturedPage[], features: SeenFeatures[]): NamedPart[] {
  const parts: NamedPart[] = [];
  const iframes = features.flatMap((item) => item.iframes);
  const images = features.reduce((sum, item) => sum + item.images, 0);
  const nav = features.some((item) => item.nav) || pages.length > 1;
  const email = features.some((item) => item.email);
  if (nav) {
    parts.push({
      name: "Navigation",
      kind: "feature",
      owner: "frontend",
      reasoning: `The public pages link to each other (${pages.length} pages captured). The clone needs the same paths and labels.`,
      lowWeeks: 0.25,
      highWeeks: 0.75,
    });
  }
  if (images > 0) {
    parts.push({
      name: "Page images",
      kind: "feature",
      owner: "designer",
      reasoning: `The capture saved ${images} public image${images === 1 ? "" : "s"}, including portraits and lesson art.`,
      lowWeeks: 0.25,
      highWeeks: 0.5,
    });
  }
  if (iframes.some((src) => /presentation|slides|docs.google/i.test(src))) {
    parts.push({
      name: "Embedded slide deck",
      kind: "feature",
      owner: "frontend",
      reasoning:
        "A public page embeds a slide deck. The clone keeps that frame; the slides themselves stay an unknown if the frame cannot be read.",
      lowWeeks: 0.5,
      highWeeks: 1,
    });
  } else if (iframes.length > 0) {
    parts.push({
      name: "Embedded content",
      kind: "feature",
      owner: "frontend",
      reasoning: `The page embeds ${iframes.length} frame${iframes.length === 1 ? "" : "s"} that the clone has to place in the same layout.`,
      lowWeeks: 0.25,
      highWeeks: 0.75,
    });
  }
  if (email) {
    parts.push({
      name: "Email signup",
      kind: "feature",
      owner: "backend",
      reasoning:
        "A public page shows an email field. The clone can show the field; sending mail stays out of scope.",
      lowWeeks: 0.25,
      highWeeks: 0.75,
    });
  }
  return parts;
}

/** Pages first, then the capabilities the capture actually saw. */
export function nameParts(pages: CapturedPage[], features: SeenFeatures[]): NamedPart[] {
  const pageParts = pages.map((page, index) => {
    const name = namePage(page, index);
    const seen = features[index] ?? {
      nav: false,
      email: false,
      images: 0,
      links: 0,
      iframes: [],
    };
    const extra = Math.min(page.headings.length + seen.images, 4) * 0.25;
    return {
      name,
      kind: "page" as const,
      owner: "frontend" as const,
      reasoning: pageReason(page, name, seen),
      lowWeeks: 0.5 + extra,
      highWeeks: 1.5 + extra,
    };
  });
  return [...pageParts, ...featureParts(pages, features)];
}
