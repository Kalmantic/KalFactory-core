// Chrome 159 is the current stable (December 2026). Electron's own user agent
// includes the word Electron, and Akamai and Cloudflare reject that on sight.
// The clone window sends this identity instead, on the request and in the page.

export const CHROME_MAJOR = "159";

export const CHROME_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

export const CHROME_SEC_CH_UA = `"Google Chrome";v="${CHROME_MAJOR}", "Not/A)Brand";v="8", "Chromium";v="${CHROME_MAJOR}"`;

export const CHROME_SEC_CH_UA_PLATFORM = '"macOS"';

/** Runs before the site's scripts. Hides the automation bit Electron leaves set. */
export const CLONE_PRELOAD_SOURCE = `(() => {
  const ua = ${JSON.stringify(CHROME_USER_AGENT)};
  try {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  } catch (error) {}
  try {
    Object.defineProperty(navigator, "userAgent", { get: () => ua });
  } catch (error) {}
  const data = {
    brands: [
      { brand: "Google Chrome", version: ${JSON.stringify(CHROME_MAJOR)} },
      { brand: "Not/A)Brand", version: "8" },
      { brand: "Chromium", version: ${JSON.stringify(CHROME_MAJOR)} },
    ],
    mobile: false,
    platform: "macOS",
  };
  try {
    Object.defineProperty(navigator, "userAgentData", { get: () => data });
  } catch (error) {}
})();
`;
