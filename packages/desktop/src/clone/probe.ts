import { classifyBlock } from "./block.js";
import { CHROME_SEC_CH_UA, CHROME_SEC_CH_UA_PLATFORM, CHROME_USER_AGENT } from "./identity.js";

export interface SiteProbe {
  reachable: boolean;
  summary: string;
}

/** A plain request with the same Chrome identity the clone window uses. */
export async function probeSite(url: string): Promise<SiteProbe> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "en-US,en;q=0.9",
        "User-Agent": CHROME_USER_AGENT,
        "Sec-CH-UA": CHROME_SEC_CH_UA,
        "Sec-CH-UA-Mobile": "?0",
        "Sec-CH-UA-Platform": CHROME_SEC_CH_UA_PLATFORM,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(12000),
    });
    const text = (await response.text()).slice(0, 12000);
    const block = classifyBlock({
      title: "",
      text,
      url: response.url,
      status: response.status,
      headings: [],
    });
    if (block) return { reachable: false, summary: block.message };
    if (!response.ok) {
      return { reachable: false, summary: `The site answered ${response.status}.` };
    }
    return { reachable: true, summary: "The site answered. You can start the clone." };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "The request failed.";
    return { reachable: false, summary: `The site did not answer. ${detail}` };
  }
}
