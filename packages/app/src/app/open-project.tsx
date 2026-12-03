import { Redirect } from "expo-router";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";

/** The app opens into the start chat; old links to the project picker land there. */
export default function OpenProjectRoute() {
  // COMPAT(openProjectRoute): added 2026-11-09, remove after 2027-05-09.
  return <Redirect href={buildNewWorkspaceRoute()} />;
}
