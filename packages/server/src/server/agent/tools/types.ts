import type { z } from "zod";

export interface openKalsToolExecutionContext {
  signal?: AbortSignal;
  sendUpdate?: (update: openKalsToolResult) => void;
}

export interface openKalsToolResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export interface openKalsToolConfig {
  title?: string;
  description?: string;
  inputSchema?: z.ZodRawShape | z.ZodType;
  outputSchema?: z.ZodRawShape;
}

export interface openKalsToolDefinition extends openKalsToolConfig {
  name: string;
  description: string;
  handler: (input: unknown, context: openKalsToolExecutionContext) => Promise<openKalsToolResult>;
}

export interface openKalsToolCatalog {
  tools: ReadonlyMap<string, openKalsToolDefinition>;
  getTool(name: string): openKalsToolDefinition | undefined;
  executeTool(
    name: string,
    input: unknown,
    context?: openKalsToolExecutionContext,
  ): Promise<openKalsToolResult>;
}

export interface openKalsToolRuntimeContext {
  callerAgentId?: string;
  enableVoiceTools?: boolean;
  voiceOnly?: boolean;
}

export type openKalsToolCatalogFactory = (
  context: openKalsToolRuntimeContext,
) => openKalsToolCatalog | Promise<openKalsToolCatalog>;
