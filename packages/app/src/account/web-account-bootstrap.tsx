import { useEffect } from "react";
import { getIsElectron, isWeb } from "@/constants/platform";
import { googleReturnHasResult } from "./web-account";
import { resolveWebAccountService } from "./web-account-runtime";

export function WebAccountBootstrap() {
  useEffect(() => {
    if (!isWeb || getIsElectron()) return;
    const accounts = resolveWebAccountService();
    if (!accounts) return;
    const href = window.location.href;
    if (!googleReturnHasResult(href)) return;
    void accounts.completeGoogleReturn(href).finally(() => {
      const next = new URL(href);
      next.search = "";
      window.history.replaceState(null, "", `${next.pathname}${next.hash}`);
    });
  }, []);
  return null;
}
