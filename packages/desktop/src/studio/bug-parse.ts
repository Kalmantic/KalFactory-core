export interface Hit {
  kind: string;
  message: string;
  file: string | null;
  line: number | null;
  at: number;
  detail: string;
}

export function plain(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 27) {
      while (index < text.length && text[index] !== "m") index += 1;
      continue;
    }
    out += text[index];
  }
  return out;
}

export function placeOf(file: string | null, message: string, hint = ""): string {
  const text = `${file ?? ""} ${message} ${hint}`.toLowerCase();
  if (text.includes("signup") || text.includes("sign-up")) return "the signup page";
  if (file?.includes("/api/")) return "the local API";
  if (file?.includes("page.tsx")) return "the home page";
  if (file) return file;
  return "the app";
}

export function whatOf(hit: Hit, hint = ""): string {
  const where = placeOf(hit.file, hit.message, hint);
  if (hit.kind === "network") return `A request failed on ${where}`;
  return `A crash on ${where}`;
}

export function trace(text: string): { file: string | null; line: number | null } {
  const match = plain(text).match(/((?:app|components)\/[\w./-]+\.(?:tsx|ts|jsx|js)):(\d+)/);
  if (!match) return { file: null, line: null };
  return { file: match[1] ?? null, line: Number(match[2]) };
}

export function fingerprint(hit: Hit): string {
  if (hit.file && hit.line) return `${hit.kind}|${hit.file}|${hit.line}`;
  const message = hit.message.replace(/\d+/g, "#").slice(0, 160);
  return `${hit.kind}|${hit.file ?? ""}|${hit.line ?? ""}|${message}`;
}

function isHttpFail(line: string): boolean {
  return /\b(?:GET|POST|PUT|PATCH|DELETE)\b.*\b[45]\d\d\b/.test(line);
}

function isNoise(line: string): boolean {
  return (
    line.includes("/.next/") ||
    line.includes("/api/factory-log") ||
    line.includes("Compiling /_error") ||
    line.includes("webpack.cache")
  );
}

function isErrorStart(line: string): boolean {
  const text = line.trim();
  if (isNoise(text)) return false;
  return (
    text.startsWith("⨯") ||
    /^error:/i.test(text) ||
    /failed to compile/i.test(text) ||
    /unhandled/i.test(text)
  );
}

function startsNewCrash(line: string): boolean {
  const text = line.trim();
  return text.startsWith("⨯") || /failed to compile/i.test(text);
}

function isBlockEnd(line: string): boolean {
  const text = line.trim();
  return text.startsWith("✓") || text.startsWith("○") || isHttpFail(text) || /^GET\b/.test(text);
}

function hitFrom(kind: string, message: string, detail: string): Hit {
  const found = trace(detail);
  return {
    kind,
    message: message.slice(0, 240),
    file: found.file,
    line: found.line,
    at: Date.now(),
    detail,
  };
}

/** One Next compile or runtime failure becomes one hit, with the file and line. */
export function fromServer(text: string): Hit[] {
  const lines = plain(text).split("\n");
  const hits: Hit[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (isErrorStart(line)) {
      const block = [line];
      index += 1;
      while (
        index < lines.length &&
        !isBlockEnd(lines[index] ?? "") &&
        !startsNewCrash(lines[index] ?? "")
      ) {
        block.push(lines[index] ?? "");
        index += 1;
      }
      const detail = block.join("\n").trim();
      hits.push(hitFrom("server", line.trim(), detail));
      continue;
    }
    // A 500 right after a compile crash is the same failure, not a second bug.
    if (isHttpFail(line) && !hits.at(-1)?.file) {
      hits.push(hitFrom("server", line.trim(), line.trim()));
    }
    index += 1;
  }
  return hits;
}

/** True when the last server event is a successful compile or a 2xx response. */
export function serverRecovered(text: string): boolean {
  const lines = plain(text).split("\n");
  let lastError = -1;
  let lastOk = -1;
  lines.forEach((line, index) => {
    if (isErrorStart(line) || isHttpFail(line)) lastError = index;
    // A later compile line is not recovery. The last page response has to succeed.
    if (/\b(?:GET|POST)\b.*\b2\d\d\b/.test(line)) lastOk = index;
  });
  return lastOk > lastError;
}

function readJson(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function fromJsonl(text: string, fallbackKind: string): Hit[] {
  const hits: Hit[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const parsed = readJson(line);
    if (!parsed) continue;
    if (parsed.level === "warn") continue;
    let message = "The preview reported an error.";
    if (typeof parsed.message === "string") message = parsed.message;
    else if (typeof parsed.url === "string") {
      const status = typeof parsed.status === "number" ? parsed.status : "failed";
      message = `${status} ${parsed.url}`;
    }
    const stack = typeof parsed.stack === "string" ? parsed.stack : message;
    const fileHint = typeof parsed.file === "string" ? parsed.file : "";
    const found = trace(`${stack} ${fileHint}`);
    hits.push({
      kind: typeof parsed.kind === "string" ? parsed.kind : fallbackKind,
      message,
      file: found.file ?? (fileHint || null),
      line: found.line ?? (typeof parsed.line === "number" ? parsed.line : null),
      at: typeof parsed.at === "number" ? parsed.at : Date.now(),
      detail: stack,
    });
  }
  return hits;
}

export function fromMain(text: string): Hit[] {
  const hits: Hit[] = [];
  for (const line of plain(text).split("\n")) {
    if (!/\berror\b/i.test(line)) continue;
    hits.push(hitFrom("main", line.trim(), line.trim()));
  }
  return hits;
}
