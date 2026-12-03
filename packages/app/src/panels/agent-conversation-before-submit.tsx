import type { PluginAgentConversationProps } from "@openkals/plugin";
import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { PrimaryActionTone } from "@/composer/input/primary-action";

type AgentConversationBeforeSubmit = PluginAgentConversationProps["beforeSubmit"];
type AgentConversationSubmitResult = PluginAgentConversationProps["onSubmitResult"];

const AgentConversationBeforeSubmitContext = createContext<{
  beforeSubmit: AgentConversationBeforeSubmit;
  onSubmitResult: AgentConversationSubmitResult;
  primaryActionTone: PrimaryActionTone;
}>({ beforeSubmit: undefined, onSubmitResult: undefined, primaryActionTone: "accent" });

/**
 * Supplies a plugin-owned preflight to the host's normal agent composer without
 * changing any of its transport or permission behavior.
 */
export function AgentConversationBeforeSubmitProvider({
  beforeSubmit,
  onSubmitResult,
  primaryActionTone = "accent",
  children,
}: {
  beforeSubmit: AgentConversationBeforeSubmit;
  onSubmitResult: AgentConversationSubmitResult;
  primaryActionTone?: PrimaryActionTone;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ beforeSubmit, onSubmitResult, primaryActionTone }),
    [beforeSubmit, onSubmitResult, primaryActionTone],
  );
  return (
    <AgentConversationBeforeSubmitContext.Provider value={value}>
      {children}
    </AgentConversationBeforeSubmitContext.Provider>
  );
}

export function useAgentConversationBeforeSubmit(): AgentConversationBeforeSubmit {
  return useContext(AgentConversationBeforeSubmitContext).beforeSubmit;
}

export function useAgentConversationSubmitResult(): AgentConversationSubmitResult {
  return useContext(AgentConversationBeforeSubmitContext).onSubmitResult;
}

export function useAgentConversationPrimaryActionTone(): PrimaryActionTone {
  return useContext(AgentConversationBeforeSubmitContext).primaryActionTone;
}
