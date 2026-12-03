export interface PluginAttachmentOwner {
  serverId: string;
  client: object | null;
  pluginId: string;
  queryClient: object;
  sourceKey: string;
}

/** A cached result is selectable only by the exact host/connection/installation that opened it. */
export function ownsPluginAttachmentPicker(
  opened: PluginAttachmentOwner | null,
  current: PluginAttachmentOwner | null,
): boolean {
  if (!opened || !current || !opened.client || !current.client) return false;
  return (
    opened.serverId === current.serverId &&
    opened.client === current.client &&
    opened.pluginId === current.pluginId &&
    opened.queryClient === current.queryClient &&
    opened.sourceKey === current.sourceKey
  );
}
