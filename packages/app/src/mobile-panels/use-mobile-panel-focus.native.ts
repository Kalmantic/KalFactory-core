interface MobilePanelFocusInput {
  closeControlId: string;
  isOpen: boolean;
  isPresented: boolean;
  panel: "agent-list" | "file-explorer";
}

export function useMobilePanelFocus(_input: MobilePanelFocusInput): void {}
