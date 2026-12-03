import { describe, expect, it } from "vitest";
import {
  applyProfilerReportAppearance,
  nativeProfilerReportAppearance,
  profilerReportAppearance,
} from "./profiler-report-appearance";
import { lightTheme } from "@/styles/theme";

const report = `<!doctype html><html><head><style>:root{--s1:#2a78d6;--critical:#dc4c4c}</style></head><body><input class="t" type="radio" name="theme" id="t-auto" checked><input class="t" type="radio" name="theme" id="t-light"><input class="t" type="radio" name="theme" id="t-dark"><div class="wrap"><input class="tab" type="radio" name="pg" id="p1" checked><nav><label for="p1">Your style</label></nav><div class="arche"><div class="body">Synthetic report</div></div></div></body></html>`;

describe("embedded Profiler report appearance", () => {
  it("translates the native System alias using common defaults without changing other appearance", () => {
    const appearance = {
      ...profilerReportAppearance(lightTheme),
      uiFamily: "System",
      monoFamily: "IBM Plex Mono",
    };
    expect(nativeProfilerReportAppearance(appearance)).toEqual({
      ...appearance,
      uiFamily: "system-ui, sans-serif",
      monoFamily: "IBM Plex Mono, ui-monospace, monospace",
    });
    expect(appearance.uiFamily).toBe("System");
    expect(appearance.monoFamily).toBe("IBM Plex Mono");
  });

  it("retains native custom families first, while desktop selections stay verbatim", () => {
    const appearance = {
      ...profilerReportAppearance(lightTheme),
      uiFamily: "  Avenir Next  ",
      monoFamily: "  Courier New  ",
    };
    const normalized = nativeProfilerReportAppearance(appearance);
    expect(normalized.uiFamily).toBe("Avenir Next, sans-serif");
    expect(normalized.monoFamily).toBe("Courier New, ui-monospace, monospace");
    expect(profilerReportAppearance(lightTheme).uiFamily).toBe(lightTheme.fontFamily.ui);
    expect(profilerReportAppearance(lightTheme).monoFamily).toBe(lightTheme.fontFamily.mono);
    expect(nativeProfilerReportAppearance({ ...appearance, uiFamily: "sans-serif" }).uiFamily).toBe(
      "sans-serif",
    );
  });

  it("follows the host font, size and neutral palette without changing report data colors", () => {
    const appearance = profilerReportAppearance(lightTheme);
    const html = applyProfilerReportAppearance(report, appearance);
    expect(html).toContain(`--sans:${appearance.uiFamily}`);
    expect(html).toContain(`--bg:${appearance.surface}`);
    expect(html).toContain(`font-size:${appearance.baseSize}px`);
    expect(html).toContain("--s1:#2a78d6;--critical:#dc4c4c");
    expect(html).toContain('id="p1" checked');
    expect(html).not.toContain("<script");
  });

  it("uses the report's existing dark palette selector without changing page selection", () => {
    const html = applyProfilerReportAppearance(report, {
      ...profilerReportAppearance(lightTheme),
      colorScheme: "dark",
    });
    expect(html).toContain('id="t-dark" checked');
    expect(html).toContain('id="t-auto">');
    expect(html).toContain('id="p1" checked');
    expect(html).toContain("input.t,.themer{display:none}");
    expect(html).toContain('#p1:focus-visible~nav label[for="p1"]');
  });

  it("scales only report CSS, preserves evidence text, and safely quotes custom font stacks", () => {
    const html = applyProfilerReportAppearance(
      report.replace("Synthetic report", "Evidence says font-size:20px"),
      { ...profilerReportAppearance(lightTheme), uiFamily: '"Arial", sans-serif', baseSize: 21 },
    );
    expect(html).toContain("--sans:&quot;Arial&quot;, sans-serif");
    expect(html).toContain("--openfactory-report-scale:1.4");
    expect(html).toContain("Evidence says font-size:20px");
    expect(html).toContain("minmax(min(100%,300px),1fr)");
    expect(html).not.toContain("allow-same-origin");
  });

  it("leaves unsupported legacy markup readable and does not mutate the source report", () => {
    expect(
      applyProfilerReportAppearance(
        "<div>Legacy report</div>",
        profilerReportAppearance(lightTheme),
      ),
    ).toBe("<div>Legacy report</div>");
    applyProfilerReportAppearance(report, profilerReportAppearance(lightTheme));
    expect(report).not.toContain("data-openfactory-profiler-appearance");
  });
});
