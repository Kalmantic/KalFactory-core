import type { PluginAttachmentSourceContribution } from "./contracts.js";

export {
  PluginAttachmentItemSchema,
  PluginAttachmentSearchPayloadSchema,
  type PluginAttachmentItem,
  type PluginAttachmentSearchPayload,
} from "./attachments.js";
export type {
  PluginAttachmentSourceContribution,
  PluginHandlerContext,
  PluginCallerIdentity,
  PluginRpcCaller,
  PluginTrustedHostContext,
  PluginPackagedRuntimeLocation,
} from "./contracts.js";
export { defineRpc, type PluginRpcContract } from "./rpc.js";
export { recoveryFailureKind } from "./agent-recovery-signals.js";
export {
  RecoveryConstraintsSchema,
  RecoveryConstraintBlockSchema,
  RecoveryTargetEnforcementSchema,
  evaluateRecoveryAdmission,
  evaluateRecordedResultAcceptance,
  recoveryConstraintMessages,
  type RecoveryConstraints,
  type RecoveryConstraintBlock,
  type RecoveryTargetEnforcement,
  type RecoveryAdmission,
} from "./agent-recovery-constraints.js";
export {
  hasRecoveryModelAccess,
  type RecoveryProviderAccess,
  type RecoveryModelAccess,
} from "./agent-recovery-access.js";
export {
  AGENT_RECOVERY_OWNER_RPC,
  AGENT_RECOVERY_OWNER_LABELS,
  AgentRecoveryOwnerRequestSchema,
  AgentRecoveryOwnerReplySchema,
  type AgentRecoveryOwnerRequest,
  type AgentRecoveryOwnerReply,
  FactoryRecoverySourceControlSchema,
  FactoryRecoverySourceRetirementSchema,
  type FactoryRecoverySourceControl,
  type FactoryRecoverySourceRetirement,
} from "./agent-recovery-owner.js";

export function defineAttachmentSource<Definition extends PluginAttachmentSourceContribution>(
  definition: Definition,
): Definition {
  return definition;
}
