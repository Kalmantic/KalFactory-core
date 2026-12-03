import type { NativeStackNavigatorProps } from "@react-navigation/native-stack";
import { AppearanceStyleBoundary } from "@/components/appearance-style-boundary";
import { isNative } from "@/constants/platform";

type AppearanceRouteOwner = "root" | "host";
type AppearanceBoundaryPlatform = "native" | "web";

const HOST_PARENT_ROUTE = "h/[serverId]";
const HOST_PLUGIN_ROUTES = new Set([
  "plugin/[pluginId]/[surfaceId]",
  "plugin/[pluginId]/[contributionKind]/[contributionId]",
]);

export function appearanceBoundaryOwnsRoute(
  owner: AppearanceRouteOwner,
  routeName: string,
  params?: Readonly<Record<string, unknown>>,
  platform: AppearanceBoundaryPlatform = "web",
): boolean {
  if (owner === "root") {
    if (routeName === HOST_PARENT_ROUTE) return false;

    // The web editor must retain its focused numeric inputs across a successful
    // settings write. Its passive preview owns a smaller keyed boundary.
    if (
      platform === "web" &&
      routeName === "settings/[section]" &&
      params?.section === "appearance"
    ) {
      return false;
    }

    // Native tracked styles repaint the Appearance editor without remounting its
    // focused inputs. Keep an unresolved section mounted until its slug arrives.
    if (platform === "native" && routeName === "settings/[section]") {
      return typeof params?.section === "string" && params.section !== "appearance";
    }
    return true;
  }

  // Plugin surfaces receive colors and typography through their reactive host
  // theme contract. Keeping them mounted preserves in-progress plugin UI state.
  return !HOST_PLUGIN_ROUTES.has(routeName);
}

type AppearanceScreenLayout = NonNullable<NativeStackNavigatorProps["screenLayout"]>;

function createAppearanceScreenLayout(owner: AppearanceRouteOwner): AppearanceScreenLayout {
  return ({ children, route }) =>
    appearanceBoundaryOwnsRoute(
      owner,
      route.name,
      route.params as Readonly<Record<string, unknown>> | undefined,
      isNative ? "native" : "web",
    ) ? (
      <AppearanceStyleBoundary>{children}</AppearanceStyleBoundary>
    ) : (
      children
    );
}

export const rootAppearanceScreenLayout = createAppearanceScreenLayout("root");
export const hostAppearanceScreenLayout = createAppearanceScreenLayout("host");
