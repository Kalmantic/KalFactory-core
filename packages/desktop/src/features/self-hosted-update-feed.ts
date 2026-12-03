export function configuredUpdateFeed(environment: NodeJS.ProcessEnv = process.env): URL | null {
  const value = environment.SOFTWARE_FACTORY_UPDATE_URL?.trim();
  if (!value) return null;
  const url = new URL(value);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "Use an HTTPS update feed (or loopback HTTP) without embedded credentials, query or fragment.",
    );
  }
  return url;
}

export function isAllowedSelfHostedUpdateUrl(
  value: string,
  feed = configuredUpdateFeed(),
): boolean {
  if (!feed) return false;
  try {
    const url = new URL(value);
    return url.origin === feed.origin && !url.username && !url.password;
  } catch {
    return false;
  }
}
