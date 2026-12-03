import type { AgentTimelineItem } from "./agent-sdk-types.js";
import type { LastLogicalAssistantSegment } from "./assistant-message-projection.js";

export interface AgentTimelineRow {
  seq: number;
  timestamp: string;
  item: AgentTimelineItem;
  readonly turnId?: string;
  readonly providerMessageId?: string;
}

export interface AgentTimelineCursor {
  epoch: string;
  seq: number;
}

export type AgentTimelineFetchDirection = "tail" | "before" | "after";

export interface AgentTimelineFetchOptions {
  direction?: AgentTimelineFetchDirection;
  cursor?: AgentTimelineCursor;
  /**
   * Number of canonical rows to return.
   * - undefined: store default
   * - 0: all rows in the selected window
   */
  limit?: number;
}

export interface AgentTimelineWindow {
  minSeq: number;
  maxSeq: number;
  nextSeq: number;
}

/** A committed canonical transcript and whether provider history is fully represented. */
export interface AgentTimelineSnapshot {
  rows: AgentTimelineRow[];
  historyComplete: boolean;
}

export interface AgentTimelineFetchResult {
  epoch: string;
  direction: AgentTimelineFetchDirection;
  reset: boolean;
  staleCursor: boolean;
  gap: boolean;
  window: AgentTimelineWindow;
  hasOlder: boolean;
  hasNewer: boolean;
  rows: AgentTimelineRow[];
}

export interface AgentTimelineCompleteCommittedView {
  page: AgentTimelineFetchResult;
  fullTimeline: AgentTimelineFetchResult;
}

export interface AgentTimelineStore {
  fetchCompleteCommittedView(
    agentId: string,
    options?: AgentTimelineFetchOptions,
  ): Promise<AgentTimelineCompleteCommittedView | null>;
  appendCommitted(
    agentId: string,
    item: AgentTimelineItem,
    options?: { timestamp?: string; turnId?: string },
  ): Promise<AgentTimelineRow>;
  fetchCommitted(
    agentId: string,
    options?: AgentTimelineFetchOptions,
  ): Promise<AgentTimelineFetchResult>;
  getLatestCommittedSeq(agentId: string): Promise<number>;
  getCommittedRows(agentId: string): Promise<AgentTimelineRow[]>;
  getCommittedSnapshot(agentId: string): Promise<AgentTimelineSnapshot>;
  getLastItem(agentId: string, options?: { beforeSeq?: number }): Promise<AgentTimelineItem | null>;
  getLastLogicalAssistantSegment(
    agentId: string,
    options?: { beforeSeq?: number },
  ): Promise<LastLogicalAssistantSegment | null>;
  deleteAgent(agentId: string): Promise<void>;
  bulkInsert(agentId: string, rows: readonly AgentTimelineRow[]): Promise<void>;
  replaceCommittedSnapshot(agentId: string, snapshot: AgentTimelineSnapshot): Promise<void>;
  updateCommittedRow(agentId: string, row: AgentTimelineRow): Promise<void>;
}
