import type { ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import { createHash, type Hash } from "node:crypto";
import type { Logger } from "pino";
import { z } from "zod";

import { terminateWithTreeKill } from "../../../../utils/tree-kill.js";

const DEFAULT_TIMEOUT_MS = 14 * 24 * 60 * 60 * 1000;
const APP_SERVER_GRACEFUL_SHUTDOWN_TIMEOUT_MS = 2_000;
const APP_SERVER_FORCE_SHUTDOWN_TIMEOUT_MS = 1_000;
const STDERR_BUFFER_LIMIT = 8192;

export type CodexTransportMethod =
  | "initialize"
  | "turn_start"
  | "turn_interrupt"
  | "thread_start"
  | "thread_resume"
  | "config_read"
  | "other";
export type CodexTransportNotification =
  | "turn_started"
  | "turn_completed"
  | "thread_started"
  | "item_started"
  | "item_completed"
  | "error"
  | "other";
type RequestFact = Readonly<{ requestHash: string; method: CodexTransportMethod }>;
type StderrSummary = Readonly<{
  bytes: number;
  chunks: number;
  prefixBytes: number;
  prefixSha256: string;
  overflow: boolean;
}>;
type CloseSummary = Readonly<{
  code: number | null;
  signal: "SIGTERM" | "SIGKILL" | "other" | null;
  disposed: boolean;
}>;
const ERROR_UNIT_KINDS = [
  "contextWindowExceeded",
  "sessionBudgetExceeded",
  "usageLimitExceeded",
  "serverOverloaded",
  "cyberPolicy",
  "internalServerError",
  "unauthorized",
  "badRequest",
  "threadRollbackFailed",
  "sandboxError",
  "other",
] as const;
const ERROR_OBJECT_KINDS = [
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
  "activeTurnNotSteerable",
] as const;
const ERROR_HTTP_STATUSES = [
  400, 401, 403, 404, 408, 409, 413, 422, 425, 429, 500, 502, 503, 504,
] as const;
export interface CodexTransportErrorSummary {
  readonly kind:
    | (typeof ERROR_UNIT_KINDS)[number]
    | (typeof ERROR_OBJECT_KINDS)[number]
    | "none"
    | "unknown";
  readonly httpStatusCode: (typeof ERROR_HTTP_STATUSES)[number] | null;
  readonly httpStatusClass: "allowlisted" | "other" | "not_provided" | "not_applicable" | "invalid";
  readonly willRetry: boolean | null;
  readonly projection: "recognized" | "unknown" | "invalid";
}
/** Inferred from bounded untrusted display text; never a typed cause or action authority. */
export interface CodexTransportErrorTextSummary {
  readonly provenance: "inferred_text";
  readonly detailsStatus:
    | "absent"
    | "nonstring"
    | "oversize"
    | "recognized"
    | "unknown"
    | "invalid";
  readonly category:
    | "connection_failed"
    | "response_read_failed"
    | "stream_before_completion"
    | "request_timeout"
    | "timeout"
    | "unexpected_http_status"
    | "unknown";
  readonly stage: "connection" | "response_stream" | "http_response" | "unknown";
  readonly transportHint: "timeout" | "network" | "request_build" | "unknown";
  readonly inferredHttpStatusCode: (typeof ERROR_HTTP_STATUSES)[number] | null;
  readonly retryNotice: boolean;
}
function retryNotice(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 8192 || !value.startsWith("Reconnecting... "))
    return false;
  let cursor = 16;
  const digits = () => {
    const start = cursor;
    while (
      cursor < value.length &&
      value.charCodeAt(cursor) >= 48 &&
      value.charCodeAt(cursor) <= 57
    )
      cursor++;
    return cursor > start;
  };
  return digits() && value[cursor++] === "/" && digits() && cursor === value.length;
}
function projectErrorText(params: unknown): CodexTransportErrorTextSummary {
  const error = observationField(params, "error");
  const details = observationField(error, "additionalDetails");
  const notice = retryNotice(observationField(error, "message"));
  let category: CodexTransportErrorTextSummary["category"] = "unknown";
  let stage: CodexTransportErrorTextSummary["stage"] = "unknown";
  let transportHint: CodexTransportErrorTextSummary["transportHint"] = "unknown";
  let status: CodexTransportErrorTextSummary["inferredHttpStatusCode"] = null;
  let detailsStatus: CodexTransportErrorTextSummary["detailsStatus"] = "unknown";
  if (details === undefined || details === null) detailsStatus = "absent";
  else if (typeof details !== "string") detailsStatus = "nonstring";
  else if (details.length > 8192) detailsStatus = "oversize";
  if (typeof details === "string" && details.length <= 8192) {
    let offset = 0;
    if (details.startsWith("Connection failed: ")) {
      category = "connection_failed";
      stage = "connection";
      offset = 19;
    } else if (details.startsWith("Error while reading the server response: ")) {
      category = "response_read_failed";
      stage = "response_stream";
      offset = 41;
    } else if (details.startsWith("stream disconnected before completion: ")) {
      category = "stream_before_completion";
      stage = "response_stream";
    } else if (details === "request timed out") category = "request_timeout";
    else if (details === "timeout") category = "timeout";
    else if (details.startsWith("unexpected status ")) {
      category = "unexpected_http_status";
      stage = "http_response";
      status =
        ERROR_HTTP_STATUSES.find(
          (code) =>
            details.startsWith(String(code), 18) && (details[21] === " " || details[21] === ":"),
        ) ?? null;
    }
    if (offset) {
      if (details.length === offset + 7 && details.startsWith("timeout", offset))
        transportHint = "timeout";
      else if (details.startsWith("network error: ", offset)) transportHint = "network";
      else if (details.startsWith("request build error: ", offset)) transportHint = "request_build";
    }
    if (category !== "unknown") detailsStatus = "recognized";
  }
  return Object.freeze({
    provenance: "inferred_text",
    detailsStatus,
    category,
    stage,
    transportHint,
    inferredHttpStatusCode: status,
    retryNotice: notice,
  });
}
function isObservationObject(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}
function observationField(value: unknown, key: string): unknown {
  if (!isObservationObject(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, "value")) throw new Error("Invalid observation field");
  return descriptor.value;
}
function isObservationHttpStatus(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599;
}
function projectErrorNotification(params: unknown): CodexTransportErrorSummary {
  const retry = observationField(params, "willRetry");
  const willRetry = typeof retry === "boolean" ? retry : null;
  function summary(
    kind: CodexTransportErrorSummary["kind"],
    projection: CodexTransportErrorSummary["projection"],
    httpStatusCode: CodexTransportErrorSummary["httpStatusCode"] = null,
    httpStatusClass: CodexTransportErrorSummary["httpStatusClass"] = "not_applicable",
  ): CodexTransportErrorSummary {
    return Object.freeze({
      kind,
      httpStatusCode,
      httpStatusClass,
      willRetry,
      projection: willRetry === null ? "invalid" : projection,
    });
  }
  // Typed projection consumes fixed fields only; text inference is separate and IDs stay private.
  const info = observationField(observationField(params, "error"), "codexErrorInfo");
  if (info === null) return summary("none", "recognized");
  if (typeof info === "string") {
    if (info.length > 64) return summary("unknown", "invalid");
    const kind = ERROR_UNIT_KINDS.find((candidate) => candidate === info);
    return summary(kind ?? "unknown", kind ? "recognized" : "unknown");
  }
  if (!isObservationObject(info)) return summary("unknown", "invalid");
  let kind: (typeof ERROR_OBJECT_KINDS)[number] | undefined;
  let payload: unknown;
  for (const candidate of ERROR_OBJECT_KINDS) {
    const value = observationField(info, candidate);
    if (value === undefined) continue;
    if (kind) return summary("unknown", "invalid");
    kind = candidate;
    payload = value;
  }
  if (!kind) return summary("unknown", "unknown");
  if (!isObservationObject(payload))
    return summary(
      kind,
      "invalid",
      null,
      kind === "activeTurnNotSteerable" ? "not_applicable" : "invalid",
    );
  if (kind === "activeTurnNotSteerable") return summary(kind, "recognized");
  const status = observationField(payload, "httpStatusCode");
  if (status === null || status === undefined)
    return summary(kind, "recognized", null, "not_provided");
  if (!isObservationHttpStatus(status)) return summary(kind, "invalid", null, "invalid");
  const allowed = ERROR_HTTP_STATUSES.find((candidate) => candidate === status);
  return allowed === undefined
    ? summary(kind, "recognized", null, "other")
    : summary(kind, "recognized", allowed, "allowlisted");
}
export type CodexTransportObservation =
  | Readonly<{ type: "write_returned"; request: RequestFact; acceptedIntoBuffer: boolean }>
  | Readonly<{
      type: "response_matched";
      request: RequestFact;
      outcome: "ok" | "error";
      errorClass:
        | "invalid_request"
        | "method_not_found"
        | "invalid_params"
        | "internal"
        | "other"
        | null;
    }>
  | Readonly<{ type: "timeout"; request: RequestFact }>
  | Readonly<{
      type: "notification";
      method: CodexTransportNotification;
      unknownMethodHash: string | null;
      errorSummary?: CodexTransportErrorSummary;
      errorTextSummary?: CodexTransportErrorTextSummary;
    }>
  | Readonly<{ type: "stderr_summary"; summary: StderrSummary }>
  | Readonly<{ type: "closed"; close: CloseSummary }>;
export type CodexTransportObservationReceipt = Readonly<{
  observerFailures: number;
  incomplete: boolean;
  emitted: number;
  capped: boolean;
  pendingCorrelations: number;
  stderr: StderrSummary;
  close: CloseSummary | null;
}>;
export interface CodexTransportObservationPort {
  readonly observe: (event: CodexTransportObservation) => void;
  readonly captureReceipt: (getReceipt: () => CodexTransportObservationReceipt) => void;
}
const REQUEST_METHODS: Readonly<Record<string, CodexTransportMethod>> = {
  initialize: "initialize",
  "turn/start": "turn_start",
  "turn/interrupt": "turn_interrupt",
  "thread/start": "thread_start",
  "thread/resume": "thread_resume",
  "config/read": "config_read",
};
const NOTIFICATION_METHODS: Readonly<Record<string, CodexTransportNotification>> = {
  "turn/started": "turn_started",
  "turn/completed": "turn_completed",
  "thread/started": "thread_started",
  "item/started": "item_started",
  "item/completed": "item_completed",
  error: "error",
};

interface JsonRpcRequest {
  id: number;
  method: string;
  params?: unknown;
}

interface JsonRpcResponse {
  id: number;
  result?: unknown;
  error?: { message?: string; code?: string | number; data?: unknown };
}

interface JsonRpcNotification {
  method: string;
  params?: unknown;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class CodexAppServerRpcError extends Error {
  constructor(
    message: string,
    readonly code: string | number | undefined,
    readonly data: unknown,
  ) {
    super(message);
    this.name = "CodexAppServerRpcError";
  }
}

type RequestHandler = (params: unknown, requestId: number) => unknown;
type NotificationHandler = (method: string, params: unknown) => void;
type UnexpectedTerminationHandler = (error: Error) => void;

export interface CodexThreadForkParams {
  threadId: string;
  path?: string | null;
  model?: string | null;
  modelProvider?: string | null;
  serviceTier?: string | null;
  cwd?: string | null;
  runtimeWorkspaceRoots?: string[] | null;
  approvalPolicy?: unknown;
  approvalsReviewer?: unknown;
  sandbox?: unknown;
  permissions?: string | null;
  config?: Record<string, unknown> | null;
  baseInstructions?: string | null;
  developerInstructions?: string | null;
  ephemeral?: boolean;
  threadSource?: unknown;
  excludeTurns?: boolean;
  persistExtendedHistory?: boolean;
}

const CodexThreadForkResponseSchema = z
  .object({
    thread: z
      .object({
        id: z.string(),
        sessionId: z.string().optional(),
        forkedFromId: z.string().nullable().optional(),
        turns: z.array(z.unknown()).optional(),
      })
      .passthrough(),
    model: z.string(),
    modelProvider: z.string(),
    serviceTier: z.string().nullable(),
    cwd: z.string(),
    runtimeWorkspaceRoots: z.array(z.string()).optional().default([]),
    instructionSources: z.array(z.string()).optional().default([]),
    approvalPolicy: z.unknown(),
    approvalsReviewer: z.unknown(),
    sandbox: z.unknown(),
    activePermissionProfile: z.unknown().optional(),
    reasoningEffort: z.string().nullable().optional(),
  })
  .passthrough();

export type CodexThreadForkResponse = z.infer<typeof CodexThreadForkResponseSchema>;

export function parseCodexThreadForkResponse(response: unknown): CodexThreadForkResponse {
  return CodexThreadForkResponseSchema.parse(response);
}

export interface CodexThreadRollbackParams {
  threadId: string;
  numTurns: number;
}

const CodexThreadRollbackResponseSchema = z
  .object({
    thread: z
      .object({
        id: z.string(),
        sessionId: z.string().optional(),
        forkedFromId: z.string().nullable().optional(),
        turns: z.array(z.unknown()).optional(),
      })
      .passthrough(),
  })
  .passthrough();

export type CodexThreadRollbackResponse = z.infer<typeof CodexThreadRollbackResponseSchema>;

export function parseCodexThreadRollbackResponse(response: unknown): CodexThreadRollbackResponse {
  return CodexThreadRollbackResponseSchema.parse(response);
}

export interface CodexAppServerTraceContext {
  agentId?: string;
  sessionId?: string;
  turnId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function isJsonRpcResponse(msg: unknown): msg is JsonRpcResponse {
  if (!isRecord(msg)) return false;
  return typeof msg.id === "number";
}

function isJsonRpcRequest(msg: unknown): msg is JsonRpcRequest {
  if (!isRecord(msg)) return false;
  return typeof msg.id === "number" && typeof msg.method === "string";
}

function isJsonRpcNotification(msg: unknown): msg is JsonRpcNotification {
  if (!isRecord(msg)) return false;
  return typeof msg.method === "string" && msg.id === undefined;
}

function readProviderSessionId(params: unknown): string | undefined {
  if (!isRecord(params)) {
    return undefined;
  }
  return typeof params.threadId === "string" ? params.threadId : undefined;
}

function readProviderTurnId(params: unknown): string | undefined {
  if (!isRecord(params)) {
    return undefined;
  }
  if (typeof params.turnId === "string") {
    return params.turnId;
  }
  const turn = params.turn;
  return isRecord(turn) && typeof turn.id === "string" ? turn.id : undefined;
}

export class CodexAppServerClient {
  private readonly rl: readline.Interface;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private notificationHandler: NotificationHandler | null = null;
  private unexpectedTerminationHandler: UnexpectedTerminationHandler | null = null;
  private nextId = 1;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;
  private stderrBuffer = "";
  private observerFailures = 0;
  private observationIncomplete = false;
  private observationEmitted = 0;
  private observationCapped = false;
  private readonly correlations = new Map<number, RequestFact>();
  private stderrHash: Hash | null = null;
  private stderrBytes = 0;
  private stderrChunks = 0;
  private stderrPrefixBytes = 0;
  private observedClose: CloseSummary | null = null;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly logger: Logger,
    private readonly getTraceContext: () => CodexAppServerTraceContext = () => ({}),
    private readonly transportObservation?: CodexTransportObservationPort,
  ) {
    if (transportObservation) this.stderrHash = createHash("sha256");
    this.rl = readline.createInterface({ input: child.stdout });
    this.rl.on("line", (line) => {
      void this.handleLine(line).catch((error) => {
        this.logger.warn({ error, line }, "Failed to handle Codex app-server stdout line");
      });
    });

    child.stderr.on("data", (chunk) => {
      if (this.stderrHash) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        this.stderrBytes = Math.min(Number.MAX_SAFE_INTEGER, this.stderrBytes + bytes.length);
        this.stderrChunks = Math.min(Number.MAX_SAFE_INTEGER, this.stderrChunks + 1);
        const remaining = 65536 - this.stderrPrefixBytes;
        if (remaining > 0) {
          const prefix = bytes.subarray(0, remaining);
          this.stderrHash.update(prefix);
          this.stderrPrefixBytes += prefix.length;
        }
      }
      this.stderrBuffer += chunk.toString();
      if (this.stderrBuffer.length > STDERR_BUFFER_LIMIT) {
        this.stderrBuffer = this.stderrBuffer.slice(-STDERR_BUFFER_LIMIT);
      }
    });

    child.on("error", (err) => {
      this.logger.error({ err }, "Codex app-server child process error");
      this.handleUnexpectedTermination(err);
    });

    child.on("exit", (code, signal) => {
      const message =
        code === 0 && !signal
          ? "Codex app-server exited"
          : `Codex app-server exited with code ${code ?? "null"} and signal ${signal ?? "null"}`;
      const error = new Error(`${message}\n${this.stderrBuffer}`.trim());
      this.handleUnexpectedTermination(error);
    });
    if (transportObservation) {
      child.once("close", (code, signal) => {
        this.observedClose = Object.freeze({
          code: Number.isSafeInteger(code) ? code : null,
          signal: this.closeSignal(signal),
          disposed: this.disposed,
        });
        this.emitObservation({ type: "stderr_summary", summary: this.stderrSummary() });
        this.emitObservation({ type: "closed", close: this.observedClose });
      });
      try {
        transportObservation.captureReceipt(() => this.observationReceipt());
      } catch {
        this.observationFault();
      }
    }
  }

  setUnexpectedTerminationHandler(handler: UnexpectedTerminationHandler): void {
    this.unexpectedTerminationHandler = handler;
  }

  setNotificationHandler(handler: NotificationHandler): void {
    this.notificationHandler = handler;
  }

  setRequestHandler(method: string, handler: RequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  request(method: string, params?: unknown, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<unknown> {
    if (this.disposed) {
      return Promise.reject(new Error("Codex app-server client is closed"));
    }
    const id = this.nextId++;
    const payload: JsonRpcRequest = { id, method, params };
    const serialized = JSON.stringify(payload);
    const fact = this.correlate(id, method);
    let acceptedIntoBuffer: boolean;
    try {
      acceptedIntoBuffer = this.child.stdin.write(`${serialized}\n`);
    } catch (error) {
      this.correlations.delete(id);
      throw error;
    }
    if (fact) this.emitObservation({ type: "write_returned", request: fact, acceptedIntoBuffer });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const timeoutFact = this.correlations.get(id);
        this.correlations.delete(id);
        if (timeoutFact) this.emitObservation({ type: "timeout", request: timeoutFact });
        reject(new Error(`Codex app-server request timed out for ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  async forkThread(params: CodexThreadForkParams): Promise<CodexThreadForkResponse> {
    return parseCodexThreadForkResponse(await this.request("thread/fork", params));
  }

  async rollbackThread(params: CodexThreadRollbackParams): Promise<CodexThreadRollbackResponse> {
    return parseCodexThreadRollbackResponse(await this.request("thread/rollback", params));
  }

  notify(method: string, params?: unknown): void {
    if (this.disposed) {
      return;
    }
    const payload: JsonRpcNotification = { method, params };
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  dispose(): Promise<void> {
    this.disposePromise ??= this.disposeRuntime();
    return this.disposePromise;
  }

  private async disposeRuntime(): Promise<void> {
    this.disposed = true;
    this.unexpectedTerminationHandler = null;
    this.drainPending(new Error("Codex app-server client is closed"));
    this.rl.close();
    try {
      const result = await terminateWithTreeKill(this.child, {
        gracefulTimeoutMs: APP_SERVER_GRACEFUL_SHUTDOWN_TIMEOUT_MS,
        forceTimeoutMs: APP_SERVER_FORCE_SHUTDOWN_TIMEOUT_MS,
        onForceSignal: () => {
          this.logger.warn(
            { timeoutMs: APP_SERVER_GRACEFUL_SHUTDOWN_TIMEOUT_MS },
            "Codex app-server did not exit after SIGTERM; sending SIGKILL",
          );
        },
      });
      if (result !== "terminated" && result !== "killed")
        throw new Error("Codex app-server process-tree cleanup is unconfirmed");
    } finally {
      // EOF can let the parent disappear before its descendants are observed.
      // Tear down the stream only after the ownership-aware shutdown attempt.
      try {
        this.child.stdin.end();
      } catch {
        /* Preserve the shutdown result. */
      }
    }
  }

  private handleUnexpectedTermination(error: Error): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.rl.close();
    this.drainPending(error);
    const handler = this.unexpectedTerminationHandler;
    this.unexpectedTerminationHandler = null;
    if (!handler) {
      return;
    }
    try {
      handler(error);
    } catch (handlerError) {
      this.logger.warn({ err: handlerError }, "Codex app-server termination handler threw");
    }
  }

  private drainPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    this.correlations.clear();
  }

  private observationFault(): void {
    this.observerFailures = Math.min(Number.MAX_SAFE_INTEGER, this.observerFailures + 1);
    this.observationIncomplete = true;
  }
  private emitObservation(event: CodexTransportObservation): void {
    if (!this.transportObservation) return;
    if (this.observationEmitted >= 128) {
      this.observationCapped = true;
      this.observationIncomplete = true;
      return;
    }
    this.observationEmitted++;
    try {
      this.transportObservation.observe(Object.freeze(event));
    } catch {
      this.observationFault();
    }
  }
  private correlate(id: number, method: string): RequestFact | null {
    if (!this.transportObservation) return null;
    if (this.correlations.size >= 64) {
      this.observationIncomplete = true;
      return null;
    }
    const fact = Object.freeze({
      requestHash: createHash("sha256").update(`codex-request:${id}`).digest("hex"),
      method: Object.hasOwn(REQUEST_METHODS, method) ? REQUEST_METHODS[method] : "other",
    });
    this.correlations.set(id, fact);
    return fact;
  }
  private stderrSummary(): StderrSummary {
    return Object.freeze({
      bytes: this.stderrBytes,
      chunks: this.stderrChunks,
      prefixBytes: this.stderrPrefixBytes,
      prefixSha256: this.stderrHash?.copy().digest("hex") ?? "",
      overflow: this.stderrBytes > 65536,
    });
  }
  private observationReceipt(): CodexTransportObservationReceipt {
    return Object.freeze({
      observerFailures: this.observerFailures,
      incomplete: this.observationIncomplete,
      emitted: this.observationEmitted,
      capped: this.observationCapped,
      pendingCorrelations: this.correlations.size,
      stderr: this.stderrSummary(),
      close: this.observedClose,
    });
  }

  private closeSignal(signal: NodeJS.Signals | null): CloseSummary["signal"] {
    if (signal === null || signal === "SIGTERM" || signal === "SIGKILL") return signal;
    return "other";
  }
  private observeResponse(id: number, error: JsonRpcResponse["error"]): void {
    const fact = this.correlations.get(id);
    this.correlations.delete(id);
    if (!fact) return;
    let errorClass: Extract<CodexTransportObservation, { type: "response_matched" }>["errorClass"] =
      null;
    if (error) {
      switch (error.code) {
        case -32600:
          errorClass = "invalid_request";
          break;
        case -32601:
          errorClass = "method_not_found";
          break;
        case -32602:
          errorClass = "invalid_params";
          break;
        case -32603:
          errorClass = "internal";
          break;
        default:
          errorClass = "other";
      }
    }
    this.emitObservation({
      type: "response_matched",
      request: fact,
      outcome: error ? "error" : "ok",
      errorClass,
    });
  }
  private observeNotification(rawMethod: string, params: unknown): void {
    if (!this.transportObservation) return;
    const method = Object.hasOwn(NOTIFICATION_METHODS, rawMethod)
      ? NOTIFICATION_METHODS[rawMethod]
      : "other";
    let unknownMethodHash: string | null = null;
    if (method === "other") {
      if (Buffer.byteLength(rawMethod) <= 256)
        unknownMethodHash = createHash("sha256").update(rawMethod).digest("hex");
      else this.observationIncomplete = true;
    }
    let errorSummary: CodexTransportErrorSummary | undefined;
    let errorTextSummary: CodexTransportErrorTextSummary | undefined;
    if (rawMethod === "error") {
      try {
        errorSummary = projectErrorNotification(params);
        errorTextSummary = projectErrorText(params);
      } catch {
        this.observationIncomplete = true;
        errorTextSummary = Object.freeze({
          provenance: "inferred_text",
          detailsStatus: "invalid",
          category: "unknown",
          stage: "unknown",
          transportHint: "unknown",
          inferredHttpStatusCode: null,
          retryNotice: false,
        });
        errorSummary = Object.freeze({
          kind: "unknown",
          httpStatusCode: null,
          httpStatusClass: "invalid",
          willRetry: null,
          projection: "invalid",
        });
      }
    }
    this.emitObservation({
      type: "notification",
      method,
      unknownMethodHash,
      ...(errorSummary ? { errorSummary } : {}),
      ...(errorTextSummary ? { errorTextSummary } : {}),
    });
  }

  private writeJsonRpcResponse(response: JsonRpcResponse): void {
    if (this.disposed || this.child.stdin.destroyed || !this.child.stdin.writable) {
      return;
    }
    try {
      this.child.stdin.write(`${JSON.stringify(response)}\n`);
    } catch (error) {
      this.logger.debug({ error }, "Failed to write Codex app-server JSON-RPC response");
    }
  }

  private async handleLine(line: string): Promise<void> {
    if (!line.trim()) return;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (error) {
      this.logger.warn({ error, line }, "Ignoring non-JSON Codex app-server stdout line");
      return;
    }

    if (!isRecord(raw)) {
      this.logger.warn({ line }, "Parsed JSON is not an object");
      return;
    }

    if (isJsonRpcResponse(raw)) {
      const id = raw.id;
      if (raw.result !== undefined || raw.error) {
        const pending = this.pending.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.pending.delete(id);
        this.observeResponse(id, raw.error);
        if (raw.error) {
          pending.reject(
            new CodexAppServerRpcError(
              raw.error.message ?? "Unknown error",
              raw.error.code,
              raw.error.data,
            ),
          );
        } else {
          pending.resolve(raw.result);
        }
        return;
      }

      if (isJsonRpcRequest(raw)) {
        const request = raw;
        this.traceRawEvent(request);
        const handler = this.requestHandlers.get(request.method);
        try {
          const result = handler ? await handler(request.params, request.id) : {};
          this.writeJsonRpcResponse({ id: request.id, result });
        } catch (error) {
          this.writeJsonRpcResponse({
            id: request.id,
            error: { message: error instanceof Error ? error.message : String(error) },
          });
        }
        return;
      }
    }

    if (isJsonRpcNotification(raw)) {
      this.observeNotification(raw.method, raw.params);
      this.traceRawEvent(raw);
      this.notificationHandler?.(raw.method, raw.params);
    }
  }

  private traceRawEvent(raw: JsonRpcRequest | JsonRpcNotification): void {
    const traceContext = this.getTraceContext();
    this.logger.trace(
      {
        provider: "codex",
        agentId: traceContext.agentId,
        sessionId: traceContext.sessionId ?? readProviderSessionId(raw.params),
        turnId: traceContext.turnId ?? readProviderTurnId(raw.params),
        method: raw.method,
        params: raw.params,
        rawEvent: raw,
      },
      "provider.codex.raw_event",
    );
  }
}
