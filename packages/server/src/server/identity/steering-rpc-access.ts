import type { SessionInboundMessage } from "../messages.js";

// An allowlist keeps a newly added mutation closed to viewers until reviewed.
const READ_ONLY_RPC_TYPES = new Set<SessionInboundMessage["type"]>([
  "client_heartbeat",
  "ping",
  "audio_played",
  "fetch_agents_request",
  "fetch_agent_request",
  "fetch_agent_history_request",
  "fetch_recent_provider_sessions_request",
  "fetch_agent_timeline_request",
  "agent.timeline.list_prompts.request",
  "agent.recovery.inspect_handoff.request",
  "agent.recovery.inspect_result.request",
  "agent.recovery.inspect_retained_turn.request",
  "agent.recovery.inspect_goal_settlement.request",
  "agent.timeline.set_subscription.request",
  "agent.provider_subagents.list.request",
  "agent.provider_subagents.timeline.get.request",
  "wait_for_finish_request",
  "agent.factory_goal.get.request",
  "agent.factory_goal.turn.wait.request",
  "fetch_workspaces_request",
  "project.list.request",
  "workspace.label.list.request",
  "workspace.label.delete.inspect.request",
  "openkals_worktree_list_request",
  "workspace_setup_status_request",
  "workspace.recovery.inspect.request",
  "checkout_status_request",
  "checkout.commits.list.request",
  "checkout.commits.file_diff.request",
  "validate_branch_request",
  "branch_suggestions_request",
  "subscribe_checkout_diff_request",
  "unsubscribe_checkout_diff_request",
  "checkout_pr_status_request",
  "pull_request_timeline_request",
  "checkout.forge.get_check_details.request",
  "checkout.github.get_check_details.request",
  "stash_list_request",
  "read_project_config_request",
  "daemon.get_status.request",
  "list_provider_models_request",
  "list_provider_modes_request",
  "list_provider_features_request",
  "list_available_providers_request",
  "get_providers_snapshot_request",
  "provider.usage.list.request",
  "skills.library.list.request",
  "agent.skills.get_status.request",
  "list_commands_request",
  "plugin.catalog.get.request",
  "plugin.list.request",
  "plugin.rpc.invoke.request",
  "file_explorer_request",
  "file_download_token_request",
  "fs.file.subscribe.request",
  "fs.file.unsubscribe.request",
  "project_icon_request",
  "project.icon.get.request",
  "list_terminals_request",
  "subscribe_terminals_request",
  "unsubscribe_terminals_request",
  "subscribe_terminal_request",
  "unsubscribe_terminal_request",
  "capture_terminal_request",
  "workspace.script.list.request",
  "schedule/list",
  "schedule/inspect",
  "schedule/logs",
]);

export function isReadOnlySessionRpc(message: SessionInboundMessage): boolean {
  return READ_ONLY_RPC_TYPES.has(message.type);
}

/** File roots are checked separately against shared workspaces by Session. */
export function viewerFileRoot(message: SessionInboundMessage): string | null {
  return "cwd" in message && typeof message.cwd === "string" ? message.cwd : null;
}

export class SteeringPermissionError extends Error {
  readonly code: string;
  constructor(status: string) {
    const pending = status === "pending";
    const expired = status === "identity_expired";
    let message = "You have read-only access to this computer.";
    if (pending) message = "The owner needs to approve steering. You can keep watching.";
    if (expired) message = "Sign in again to steer this computer.";
    super(message);
    this.name = "SteeringPermissionError";
    if (expired) this.code = "identity_expired";
    else this.code = pending ? "steer_pending_approval" : "not_allowed_to_steer";
  }
}
