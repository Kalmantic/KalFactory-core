import { describe, expect, it } from "vitest";
import { BLANK_BROWSER_PAGE, DEFAULT_BROWSER_HOME_PAGE, resolveBrowserHomePage } from "./home-page";

describe("the page a new browser tab opens", () => {
  it("is the product site until you choose another", () => {
    expect(resolveBrowserHomePage(null)).toBe(DEFAULT_BROWSER_HOME_PAGE);
    expect(DEFAULT_BROWSER_HOME_PAGE).toBe("https://www.kalmantic.com/kalfactory");
  });
  it("is blank when you clear it, and your page when you set one", () => {
    expect(resolveBrowserHomePage("  ")).toBe(BLANK_BROWSER_PAGE);
    expect(resolveBrowserHomePage("example.org")).toBe("https://example.org");
    expect(resolveBrowserHomePage("localhost:3000")).toBe("http://localhost:3000");
  });
});
