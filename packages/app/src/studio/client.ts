import { getDesktopHost } from "@/desktop/host";

const WEB = "http://127.0.0.1:7420/invoke";

export async function studioInvoke(
  command: string,
  args?: Record<string, unknown>,
): Promise<unknown> {
  const invoke = getDesktopHost()?.invoke;
  if (typeof invoke === "function") return invoke(command, args);
  const response = await fetch(WEB, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command, args }),
  });
  return response.json();
}

export function sentence(error: unknown): string {
  const raw = error instanceof Error ? error.message : "That step stopped. Try again.";
  if (raw.includes("destroyed") || raw.includes("openkals:invoke")) {
    return "The browser closed. Reopen it, then continue.";
  }
  return raw;
}
