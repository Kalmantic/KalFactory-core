import { useEffect, useRef, useState } from "react";
import { useInstalledPlugins } from "@/plugins/registry";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { parseOccupyingFactories, type OccupyingFactoryRef } from "@/utils/factory-occupancy";

const FACTORY_PLUGIN_ID = "software-factory";
const POLL_MS = 2000;

function occupyingListEqual(
  left: readonly OccupyingFactoryRef[],
  right: readonly OccupyingFactoryRef[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((factory, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      factory.serverId === other.serverId &&
      factory.factoryId === other.factoryId &&
      factory.workspaceId === other.workspaceId &&
      factory.cwd === other.cwd &&
      factory.name === other.name &&
      factory.status === other.status &&
      factory.occupiesSlot === other.occupiesSlot
    );
  });
}

export function useFactoryOccupancy(enabled = true): {
  occupying: OccupyingFactoryRef[];
  known: boolean;
} {
  const plugins = useInstalledPlugins();
  const [occupying, setOccupying] = useState<OccupyingFactoryRef[]>([]);
  const [known, setKnown] = useState(false);
  const lastByServerRef = useRef(new Map<string, OccupyingFactoryRef[]>());

  useEffect(() => {
    if (!enabled) {
      return;
    }
    let cancelled = false;
    let reading = false;

    async function tick() {
      if (cancelled || reading) {
        return;
      }
      reading = true;
      try {
        const next: OccupyingFactoryRef[] = [];
        let complete = true;
        for (const plugin of plugins) {
          if (plugin.id !== FACTORY_PLUGIN_ID) {
            continue;
          }
          const client = getHostRuntimeStore().getClient(plugin.serverId);
          if (!client) {
            complete = false;
            continue;
          }
          try {
            const output = await client.invokePluginRpc(
              FACTORY_PLUGIN_ID,
              "factory.settings.get",
              {},
            );
            if (cancelled) {
              return;
            }
            const parsed = parseOccupyingFactories(output, plugin.serverId);
            lastByServerRef.current.set(plugin.serverId, parsed);
            next.push(...parsed);
          } catch {
            const previous = lastByServerRef.current.get(plugin.serverId);
            if (previous) {
              next.push(...previous);
            } else {
              complete = false;
            }
          }
        }
        if (!cancelled) {
          if (complete) setKnown(true);
          setOccupying((current) => (occupyingListEqual(current, next) ? current : next));
        }
      } finally {
        reading = false;
      }
    }

    void tick();
    const timer = setInterval(() => {
      void tick();
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled, plugins]);

  return { occupying, known };
}
