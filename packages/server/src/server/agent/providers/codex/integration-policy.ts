const isolatedFeatures = { hooks: false, plugins: false, apps: false } as const;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Native integration isolation was not confirmed by Codex configuration");
  return value as Record<string, unknown>;
}

export function readCodexIntegrationIsolation(
  response: unknown,
): Record<string, { enabled: false }> {
  const config = record(record(response).config);
  const features = record(config.features);
  if (Object.keys(isolatedFeatures).some((key) => features[key] !== false))
    throw new Error(
      "Native integration isolation requires hooks, plugins and apps disabled at launch",
    );
  // Empty tables merge with native user/project settings; they do not clear them.
  const servers = record(config.mcp_servers);
  return Object.fromEntries(Object.keys(servers).map((name) => [name, { enabled: false }]));
}

export function applyCodexIntegrationIsolation(
  config: Record<string, unknown>,
  ambient: Record<string, { enabled: false }>,
): Record<string, unknown> {
  const explicit = config.mcp_servers === undefined ? {} : record(config.mcp_servers);
  if (Object.keys(explicit).some((name) => Object.hasOwn(ambient, name)))
    throw new Error(
      "Native integration isolation cannot merge an explicit MCP server with inherited configuration",
    );
  return {
    ...config,
    features: {
      ...(config.features === undefined ? {} : record(config.features)),
      ...isolatedFeatures,
    },
    mcp_servers: {
      ...ambient,
      ...Object.fromEntries(
        Object.entries(explicit).map(([name, server]) => [
          name,
          { ...record(server), enabled: true },
        ]),
      ),
    },
  };
}

export function codexIntegrationIsolationArgs(): string[] {
  return Object.keys(isolatedFeatures).flatMap((feature) => ["--disable", feature]);
}
