import { useEffect, useLayoutEffect, useRef } from "react";
import { usePanelStore } from "@/stores/panel-store";

interface MobilePanelFocusInput {
  closeControlId: string;
  isOpen: boolean;
  isPresented: boolean;
  panel: "agent-list" | "file-explorer";
}

interface SavedOpener {
  element: HTMLElement;
  route: string;
  workspaceId: string | null;
  semanticReturnId: string | null;
}

const WORKSPACE_EXPLORER_TOGGLE_ID = "workspace-explorer-toggle";

function workspaceIdFromRoute(): string | null {
  const match = window.location.pathname.match(/\/workspace\/([^/]+)/);
  return match?.[1] ?? null;
}

function canReceiveRestoredFocus(element: HTMLElement): boolean {
  if (
    !element.isConnected ||
    element.tabIndex < 0 ||
    element.closest("[inert], [aria-hidden='true']")
  ) {
    return false;
  }
  if (element instanceof HTMLButtonElement && element.disabled) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = getComputedStyle(element);
  if (style.display === "none" || style.visibility !== "visible") return false;
  const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  return hit === element || element.contains(hit);
}

function resolveRestoredFocus(opener: SavedOpener): HTMLElement | null {
  if (opener.route !== window.location.href || opener.workspaceId !== workspaceIdFromRoute()) {
    return null;
  }
  if (canReceiveRestoredFocus(opener.element)) return opener.element;
  if (opener.semanticReturnId !== WORKSPACE_EXPLORER_TOGGLE_ID || !opener.workspaceId) {
    return null;
  }
  const replacements = Array.from(
    document.querySelectorAll<HTMLElement>("#workspace-explorer-toggle"),
  ).filter(canReceiveRestoredFocus);
  return replacements.length === 1 ? replacements[0] : null;
}

export function useMobilePanelFocus({
  closeControlId,
  isOpen,
  isPresented,
  panel,
}: MobilePanelFocusInput): void {
  const openerRef = useRef<SavedOpener | null>(null);
  const wasActiveRef = useRef(false);

  // Store subscribers run before React commits the inert underlay, while the
  // keyboard opener is still the document's active element.
  useEffect(
    () =>
      usePanelStore.subscribe((state, previous) => {
        if (previous.mobilePanel.target !== "agent" || state.mobilePanel.target !== panel) return;
        const active = document.activeElement;
        openerRef.current =
          active instanceof HTMLElement &&
          active !== document.body &&
          active.isConnected &&
          !active.closest("[inert]")
            ? {
                element: active,
                route: window.location.href,
                workspaceId: workspaceIdFromRoute(),
                semanticReturnId:
                  panel === "file-explorer" && active.id === WORKSPACE_EXPLORER_TOGGLE_ID
                    ? WORKSPACE_EXPLORER_TOGGLE_ID
                    : null,
              }
            : null;
      }),
    [panel],
  );

  useLayoutEffect(() => {
    if (isOpen && isPresented && !wasActiveRef.current) {
      wasActiveRef.current = true;
      const frame = requestAnimationFrame(() => {
        if (usePanelStore.getState().mobilePanel.target !== panel) return;
        const closeControl = document.getElementById(closeControlId);
        if (closeControl?.isConnected && !closeControl.closest("[inert]")) {
          closeControl.focus({ preventScroll: true });
        }
      });
      return () => cancelAnimationFrame(frame);
    }

    if (!isOpen && wasActiveRef.current) {
      wasActiveRef.current = false;
      const opener = openerRef.current;
      openerRef.current = null;
      if (!opener || usePanelStore.getState().mobilePanel.target !== "agent") return;
      // A pointer close can apply its default focus after React's layout effects.
      // Restore on the next frame, once that browser action has completed.
      const frame = requestAnimationFrame(() => {
        if (usePanelStore.getState().mobilePanel.target !== "agent") return;
        resolveRestoredFocus(opener)?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [closeControlId, isOpen, isPresented, panel]);
}
