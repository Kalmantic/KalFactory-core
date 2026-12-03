import { describe, expect, it } from "vitest";
import {
  DESKTOP_USER_DATA_DIRECTORY,
  resolveDefaultDesktopUserDataPath,
} from "./distribution-paths.js";

describe("desktop distribution paths", () => {
  it("keeps the pre-distribution user-data directory for every visible identity", () => {
    expect(DESKTOP_USER_DATA_DIRECTORY).toBe("open-Factory");
    expect(resolveDefaultDesktopUserDataPath("/Users/example/Library/Application Support")).toBe(
      "/Users/example/Library/Application Support/open-Factory",
    );
  });
});
