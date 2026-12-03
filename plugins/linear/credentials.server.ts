export interface LinearEnvironment {
  read(name: "LINEAR_API_KEY"): string | undefined;
}

export type LinearCredential =
  | { status: "not_configured" }
  | { status: "invalid_configuration" }
  | { status: "configured"; source: "environment"; apiKey: string };

export function readLinearCredential(environment: LinearEnvironment): LinearCredential {
  const value = environment.read("LINEAR_API_KEY");
  if (value === undefined) return { status: "not_configured" };
  const forbiddenLine = value.includes("\0") || value.includes("\r") || value.includes("\n");
  if (Buffer.byteLength(value, "utf8") > 4096 || forbiddenLine)
    return { status: "invalid_configuration" };
  const apiKey = value.trim();
  if (!apiKey) return { status: "not_configured" };
  const control = Array.from(apiKey).some(
    (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );
  if (/\s/u.test(apiKey) || control) return { status: "invalid_configuration" };
  return { status: "configured", source: "environment", apiKey };
}
