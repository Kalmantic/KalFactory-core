import { buildHostWorkspaceOpenRoute, encodeFilePathForPathSegment } from "@/utils/host-routes";
import { resolveWorkspaceFilePaths } from "@/workspace/file-open";

export function pluginDocumentLink(input: {
  baseUrl: string;
  serverId: string;
  workspaceId: string;
  workspaceDirectory: string;
  path: string;
}): string {
  const location = resolveWorkspaceFilePaths({
    workspaceRoot: input.workspaceDirectory,
    path: input.path,
  });
  if (!location?.relativePath) throw new Error("The document is outside this workspace.");
  const route = buildHostWorkspaceOpenRoute(
    input.serverId,
    input.workspaceId,
    `file:${encodeFilePathForPathSegment(location.relativePath)}`,
  );
  return new URL(route, input.baseUrl).toString();
}
