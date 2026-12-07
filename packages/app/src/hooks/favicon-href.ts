export type FaviconStatus = "none" | "running" | "attention";
export type FaviconColorScheme = "dark" | "light";

export const FAVICON_CACHE_TAG = "kalfactory-factory-v2";

export function faviconHref(_status: FaviconStatus, colorScheme: FaviconColorScheme): string {
  return `/favicon-${colorScheme}.svg?v=${FAVICON_CACHE_TAG}`;
}
