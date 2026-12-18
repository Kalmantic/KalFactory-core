import type { CapturedPage, DesignChange, TeamRole } from "./model.js";

function pageList(pages: CapturedPage[]): string {
  if (pages.length === 0) return "No pages captured yet.";
  return pages.map((page) => `- ${page.title || page.name} (${page.url})`).join("\n");
}

/** Prompts for this site. They are saved in the project and stay editable. */
export function teamFor(url: string, pages: CapturedPage[], design: DesignChange): TeamRole[] {
  const pagesText = pageList(pages);
  const shared = `Site: ${url}\nPages:\n${pagesText}\nOne design change: ${design.title}. ${design.detail}\nThis clone stays on the local machine. Do not publish the original brand assets.`;
  return [
    {
      id: "pm",
      name: "Jason Cohen",
      role: "PM",
      prompt: `${shared}\nYou write the spec the way Jason Cohen would: name the customer, the positioning, and what to cut. Simple, lovable, complete. The spec is the only brief the others build from. Hand it to the Designer, then stop.`,
    },
    {
      id: "designer",
      name: "Julie Zhuo",
      role: "Designer",
      prompt: `${shared}\nYou own the screenshots and the one change above. Do not restyle the brand and do not add a second idea. Show the change at the checkpoint and wait. After it is approved, hand the screens and the sentence to Frontend and Backend.`,
    },
    {
      id: "frontend",
      name: "Frontend",
      role: "Frontend",
      prompt: `${shared}\nBuild the local pages from the spec and the approved change. Use the captured words. Do not copy logos, colors, or image files from the original site. Hand the pages to the check.`,
    },
    {
      id: "backend",
      name: "Backend",
      role: "Backend",
      prompt: `${shared}\nBuild the local server the pages call: /health and a session cookie. No accounts on the public site, no outbound publish. Hand the server to the check.`,
    },
  ];
}

export function specMarkdown(url: string, pages: CapturedPage[], design: DesignChange): string {
  return `# Spec\n\nCustomer: a person learning ${url} by using a local clone.\n\nPosition: the clone teaches the path through the product. It is not a published copy.\n\nCut: brand assets, extra pages, and any account on the public site.\n\nKeep:\n${pageList(pages)}\n\nOne change: ${design.title}\n${design.reason} ${design.detail}\n\nFrontend owns the pages. Backend owns /health and /session.\nDone when the check finds the pages and this change.\n`;
}
