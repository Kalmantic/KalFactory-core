import type { openKalsApi } from "@openkals/client";
import { createContext, useContext, type ReactNode } from "react";

const openKalsApiContext = createContext<openKalsApi | null>(null);

export function openKalsApiProvider({
  children,
  openkals,
}: {
  children: ReactNode;
  openkals: openKalsApi;
}) {
  return <openKalsApiContext.Provider value={openkals}>{children}</openKalsApiContext.Provider>;
}

function useOpenKals(): openKalsApi {
  const openkals = useContext(openKalsApiContext);
  if (!openkals) throw new Error("useopenKals must run inside a contributed plugin surface");
  return openkals;
}

// Keep the established plugin API spelling while giving the hook implementation
// a React-compatible name for static rules-of-hooks analysis.
export { useOpenKals as useopenKals };
