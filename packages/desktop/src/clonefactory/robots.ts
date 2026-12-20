export interface RobotsRules {
  disallowed: string[];
}

/** Parse a simple robots.txt. Missing or HTML files mean allow public pages. */
export function parseRobots(text: string): RobotsRules {
  if (text.trim().startsWith("<")) return { disallowed: [] };
  const disallowed: string[] = [];
  let applies = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const [key, ...rest] = line.split(":");
    const value = rest.join(":").trim();
    if (key?.toLowerCase() === "user-agent") {
      applies = value === "*";
      continue;
    }
    if (applies && key?.toLowerCase() === "disallow" && value) disallowed.push(value);
  }
  return { disallowed };
}

export function allowedByRobots(url: string, rules: RobotsRules): boolean {
  const path = new URL(url).pathname || "/";
  return !rules.disallowed.some((rule) => rule === "/" || (rule !== "/" && path.startsWith(rule)));
}

export async function loadRobots(origin: string): Promise<RobotsRules> {
  try {
    const response = await fetch(`${origin}/robots.txt`, {
      redirect: "follow",
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { disallowed: [] };
    return parseRobots(await response.text());
  } catch {
    return { disallowed: [] };
  }
}
