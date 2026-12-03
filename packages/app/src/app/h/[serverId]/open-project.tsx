import { Redirect } from "expo-router";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";

export default function HostOpenProjectRoute() {
  // COMPAT(hostOpenProjectRoute): added 2026-06-11, remove after 2026-12-11.
  return (
    <HostRouteBootstrapBoundary>
      <Redirect href={buildNewWorkspaceRoute()} />
    </HostRouteBootstrapBoundary>
  );
}
