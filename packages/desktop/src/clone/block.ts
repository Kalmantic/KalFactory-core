export type BlockKind = "akamai" | "cloudflare" | "captcha" | "status" | "empty";

export interface BlockInput {
  title: string;
  text: string;
  url: string;
  status: number | null;
  headings: string[];
}

export interface BlockHit {
  kind: BlockKind;
  message: string;
}

const NEXT = "This page is a check, not the site.";

function haystackOf(page: BlockInput): string {
  return `${page.title}\n${page.text}\n${page.url}`.toLowerCase();
}

function akamai(haystack: string): boolean {
  if (haystack.includes("edgesuite")) return true;
  if (!haystack.includes("access denied")) return false;
  return (
    haystack.includes("reference #") ||
    haystack.includes("permission to access") ||
    haystack.includes("akamai")
  );
}

function cloudflare(haystack: string): boolean {
  if (haystack.includes("cf-browser-verification") || haystack.includes("checking your browser")) {
    return true;
  }
  if (!haystack.includes("cloudflare")) return false;
  return (
    haystack.includes("just a moment") ||
    haystack.includes("attention required") ||
    haystack.includes("cf-ray")
  );
}

function captcha(haystack: string): boolean {
  return (
    haystack.includes("captcha") ||
    haystack.includes("recaptcha") ||
    haystack.includes("hcaptcha") ||
    haystack.includes("not a robot")
  );
}

/**
 * A block page is not the site. Callers must not save it or move the line on.
 * Captcha is included so a wall on the first response is a person step, not a capture.
 */
export function classifyBlock(page: BlockInput): BlockHit | null {
  const haystack = haystackOf(page);
  if (akamai(haystack)) {
    return {
      kind: "akamai",
      message: `Akamai is checking this browser. ${NEXT}`,
    };
  }
  if (cloudflare(haystack)) {
    return {
      kind: "cloudflare",
      message: `Cloudflare is checking this browser. ${NEXT}`,
    };
  }
  if (captcha(haystack)) {
    return {
      kind: "captcha",
      message: "This is a captcha. Finish it here, then the factory continues.",
    };
  }
  if (
    page.status === 403 ||
    page.status === 429 ||
    haystack.includes("403 forbidden") ||
    haystack.includes("too many requests")
  ) {
    const code = page.status === 429 || haystack.includes("too many requests") ? "429" : "403";
    return {
      kind: "status",
      message: `The site answered ${code}. ${NEXT}`,
    };
  }
  if (
    page.title.trim().length === 0 &&
    page.text.trim().length === 0 &&
    page.headings.length === 0
  ) {
    return {
      kind: "empty",
      message: `The page came back empty. ${NEXT}`,
    };
  }
  return null;
}
