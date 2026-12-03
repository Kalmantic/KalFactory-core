export type ProviderLaunchContext = "agent" | "factory_planning" | "factory_station";

export interface HostProviderChoice {
  providerId: string;
  useAsDefault: boolean;
}

export interface HostProviderPreferences {
  hosts: Record<string, Partial<Record<ProviderLaunchContext, HostProviderChoice>>>;
}

export interface ProviderBinding {
  kind: "require" | "prefer";
  providerId: string;
}

export interface ResolvedLaunchProvider {
  selectedProviderId: string | null;
  visibleProviderId: string | null;
  reason: "binding" | "default" | "auto";
}

const EMPTY: HostProviderPreferences = { hosts: {} };

export function emptyHostProviderPreferences(): HostProviderPreferences {
  return EMPTY;
}

export function rememberExplicitProvider(
  store: HostProviderPreferences,
  input: {
    hostId: string;
    context: ProviderLaunchContext;
    providerId: string;
    useAsDefault: boolean;
  },
): HostProviderPreferences {
  const host = store.hosts[input.hostId] ?? {};
  return {
    hosts: {
      ...store.hosts,
      [input.hostId]: {
        ...host,
        [input.context]: {
          providerId: input.providerId,
          useAsDefault: input.useAsDefault,
        },
      },
    },
  };
}

export function clearHostProviderDefault(
  store: HostProviderPreferences,
  input: { hostId: string; context: ProviderLaunchContext },
): HostProviderPreferences {
  const host = store.hosts[input.hostId];
  if (!host?.[input.context]) return store;
  const nextHost = { ...host };
  delete nextHost[input.context];
  return { hosts: { ...store.hosts, [input.hostId]: nextHost } };
}

/** Automatic failover must not write a preference. */
export function keepProviderPreferences(store: HostProviderPreferences): HostProviderPreferences {
  return store;
}

export function explicitHostProviderDefault(
  store: HostProviderPreferences,
  hostId: string,
  context: ProviderLaunchContext,
): string | null {
  const choice = store.hosts[hostId]?.[context];
  if (!choice?.useAsDefault) return null;
  return choice.providerId;
}

export function resolveLaunchProvider(input: {
  hostId: string;
  context: ProviderLaunchContext;
  store: HostProviderPreferences;
  readyProviderIds: readonly string[];
  catalogProviderIds: readonly string[];
  binding?: ProviderBinding | null;
}): ResolvedLaunchProvider {
  const binding = input.binding ?? null;
  if (binding && input.catalogProviderIds.includes(binding.providerId)) {
    if (binding.kind === "require" || input.readyProviderIds.includes(binding.providerId)) {
      return {
        selectedProviderId: binding.providerId,
        visibleProviderId: binding.providerId,
        reason: "binding",
      };
    }
    return { selectedProviderId: null, visibleProviderId: binding.providerId, reason: "binding" };
  }
  if (binding) {
    return { selectedProviderId: null, visibleProviderId: null, reason: "binding" };
  }
  const choice = input.store.hosts[input.hostId]?.[input.context];
  if (!choice?.useAsDefault) {
    return { selectedProviderId: null, visibleProviderId: null, reason: "auto" };
  }
  if (!input.catalogProviderIds.includes(choice.providerId)) {
    return { selectedProviderId: null, visibleProviderId: choice.providerId, reason: "auto" };
  }
  if (!input.readyProviderIds.includes(choice.providerId)) {
    return { selectedProviderId: null, visibleProviderId: choice.providerId, reason: "auto" };
  }
  return {
    selectedProviderId: choice.providerId,
    visibleProviderId: choice.providerId,
    reason: "default",
  };
}
