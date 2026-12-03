import { describe, expect, it } from "vitest";
import {
  buildProjectPickerOptions,
  isOpenableProjectPath,
  resolveTypedProjectPath,
} from "./project-picker-options";

describe("isOpenableProjectPath", () => {
  it("accepts POSIX, tilde, Windows drive-letter, and UNC paths", () => {
    expect(isOpenableProjectPath("/repo")).toBe(true);
    expect(isOpenableProjectPath("~/src")).toBe(true);
    expect(isOpenableProjectPath("C:\\Users\\mo")).toBe(true);
    expect(isOpenableProjectPath("c:/users/mo")).toBe(true);
    expect(isOpenableProjectPath("\\\\server\\share")).toBe(true);
  });

  it("rejects relative input", () => {
    expect(isOpenableProjectPath("repo")).toBe(false);
    expect(isOpenableProjectPath("repo/sub")).toBe(false);
    expect(isOpenableProjectPath("c:repo")).toBe(false);
    expect(isOpenableProjectPath("")).toBe(false);
  });
});

describe("resolveTypedProjectPath", () => {
  it("keeps absolute, home, and Windows paths", () => {
    expect(resolveTypedProjectPath(" /Users/k/OpenkTest ")).toBe("/Users/k/OpenkTest");
    expect(resolveTypedProjectPath("~/OpenkTest")).toBe("~/OpenkTest");
    expect(resolveTypedProjectPath("C:\\Users\\mo\\src")).toBe("C:\\Users\\mo\\src");
  });

  it("unwraps quoted and file-URL pastes", () => {
    expect(resolveTypedProjectPath('"/Users/k/OpenkTest"')).toBe("/Users/k/OpenkTest");
    expect(resolveTypedProjectPath("file:///Users/k/OpenkTest")).toBe("/Users/k/OpenkTest");
    expect(resolveTypedProjectPath("file:///Users/k/My%20Project")).toBe("/Users/k/My Project");
  });

  it("treats a pasted folder name as a home-relative path", () => {
    expect(resolveTypedProjectPath("OpenkTest")).toBe("~/OpenkTest");
  });

  it("does not invent a path for nested relative input", () => {
    expect(resolveTypedProjectPath("repo/sub")).toBeNull();
    expect(resolveTypedProjectPath("")).toBeNull();
    expect(resolveTypedProjectPath(".")).toBeNull();
  });
});

describe("buildProjectPickerOptions", () => {
  it("puts a pasted folder name first as a home-relative path", () => {
    const options = buildProjectPickerOptions({
      recommendedPaths: [],
      serverPaths: [],
      query: "OpenkTest",
    });

    expect(options).toEqual([{ kind: "path", path: "~/OpenkTest" }]);
  });

  it("puts an absolute path row first", () => {
    const options = buildProjectPickerOptions({
      recommendedPaths: ["/repo/api"],
      serverPaths: ["/repo/api"],
      query: "/repo",
    });

    expect(options).toEqual([
      { kind: "path", path: "/repo" },
      { kind: "suggestion", path: "/repo/api" },
    ]);
  });

  it("puts a home-relative path row first", () => {
    const options = buildProjectPickerOptions({
      recommendedPaths: ["/Users/mo/src/api"],
      serverPaths: ["/Users/mo/src/api"],
      query: "~/src",
    });

    expect(options).toEqual([
      { kind: "path", path: "~/src" },
      { kind: "suggestion", path: "/Users/mo/src/api" },
    ]);
  });

  it("creates an open-path row for Windows paths", () => {
    const options = buildProjectPickerOptions({
      recommendedPaths: [],
      serverPaths: [],
      query: "C:\\Users\\mo\\src",
    });

    expect(options).toEqual([{ kind: "path", path: "C:\\Users\\mo\\src" }]);
  });

  it("does not duplicate an existing suggestion", () => {
    const options = buildProjectPickerOptions({
      recommendedPaths: ["/repo/api"],
      serverPaths: ["/repo/app"],
      query: "/repo/app",
    });

    expect(options).toEqual([{ kind: "suggestion", path: "/repo/app" }]);
  });
});
