import { describe, expect, it } from "vitest";

import { classifyBlock, type BlockInput } from "./block.js";

function page(overrides: Partial<BlockInput>): BlockInput {
  return {
    title: "Analog Devices",
    text: "EngineerZone and products",
    url: "https://www.analog.com/en/index.html",
    status: 200,
    headings: ["Analog Devices"],
    ...overrides,
  };
}

describe("classifyBlock", () => {
  it("treats an Akamai edgesuite page as a block, not the site", () => {
    const hit = classifyBlock(
      page({
        title: "Access Denied",
        text: 'Access Denied\nYou don\'t have permission to access "http://www.analog.com/en/index.html" on this server.\nReference #18.abc\nhttps://errors.edgesuite.net/18.abc',
        headings: ["Access Denied"],
        status: 403,
      }),
    );
    expect(hit?.kind).toBe("akamai");
    expect(hit?.message).toContain("not the site");
  });

  it("treats a Cloudflare challenge as a block", () => {
    const hit = classifyBlock(
      page({
        title: "Just a moment...",
        text: "Checking your browser before accessing the site. Cloudflare",
        headings: [],
      }),
    );
    expect(hit?.kind).toBe("cloudflare");
  });

  it("treats a captcha wall and an empty document as blocks", () => {
    expect(classifyBlock(page({ text: "Please complete the captcha", headings: [] }))?.kind).toBe(
      "captcha",
    );
    expect(classifyBlock(page({ title: "", text: "", headings: [], status: null }))?.kind).toBe(
      "empty",
    );
  });

  it("leaves a normal page alone", () => {
    expect(classifyBlock(page({}))).toBeNull();
  });
});
