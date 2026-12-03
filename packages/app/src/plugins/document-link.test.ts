import { expect, test } from "vitest";
import { pluginDocumentLink } from "./document-link";
import { parseWorkspaceOpenIntent } from "@/utils/host-routes";

test("document links retain the selected host/workspace and encode relative Unicode filenames", () => {
  const url = new URL(
    pluginDocumentLink({
      baseUrl: "https://app.example",
      serverId: "host-B",
      workspaceId: "wks_123",
      workspaceDirectory: "/private/run",
      path: "/private/run/Outputs/审阅 #1.md",
    }),
  );
  expect(url.origin).toBe("https://app.example");
  expect(url.pathname).toContain("/h/host-B/workspace/");
  expect(parseWorkspaceOpenIntent(url.searchParams.get("open"))).toEqual({
    kind: "file",
    path: "Outputs/审阅 #1.md",
  });
  expect(url.toString()).not.toContain("private");
});
test("a link cannot escape the run workspace", () => {
  for (const path of ["../secret.txt", "/private/run-other/secret.txt", "/private/run"])
    expect(() =>
      pluginDocumentLink({
        baseUrl: "https://app.example",
        serverId: "host-B",
        workspaceId: "wks_123",
        workspaceDirectory: "/private/run",
        path,
      }),
    ).toThrow("outside this workspace");
});
