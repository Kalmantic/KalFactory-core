import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  emptyHostProviderPreferences,
  type HostProviderPreferences,
  type ProviderLaunchContext,
} from "@/provider-selection/host-provider-preference";

const STORAGE_KEY = "@openkals:host-provider-defaults";
const CONTEXTS = new Set<ProviderLaunchContext>(["agent", "factory_planning", "factory_station"]);

export async function loadHostProviderPreferences(): Promise<HostProviderPreferences> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyHostProviderPreferences();
    return parseHostProviderPreferences(JSON.parse(raw));
  } catch {
    return emptyHostProviderPreferences();
  }
}

export async function saveHostProviderPreferences(store: HostProviderPreferences): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

export function parseHostProviderPreferences(value: unknown): HostProviderPreferences {
  if (value === null || typeof value !== "object" || !("hosts" in value)) {
    return emptyHostProviderPreferences();
  }
  const hostsValue = value.hosts;
  if (hostsValue === null || typeof hostsValue !== "object") return emptyHostProviderPreferences();
  const hosts: HostProviderPreferences["hosts"] = {};
  for (const [hostId, contexts] of Object.entries(hostsValue)) {
    if (!hostId || contexts === null || typeof contexts !== "object") continue;
    const next: HostProviderPreferences["hosts"][string] = {};
    for (const [context, choice] of Object.entries(contexts)) {
      if (!CONTEXTS.has(context as ProviderLaunchContext)) continue;
      if (choice === null || typeof choice !== "object") continue;
      if (
        !("providerId" in choice) ||
        typeof choice.providerId !== "string" ||
        !choice.providerId
      ) {
        continue;
      }
      if (!("useAsDefault" in choice) || choice.useAsDefault !== true) continue;
      next[context as ProviderLaunchContext] = {
        providerId: choice.providerId,
        useAsDefault: true,
      };
    }
    hosts[hostId] = next;
  }
  return { hosts };
}
