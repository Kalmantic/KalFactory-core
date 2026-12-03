import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import type { AgentTimelineRow } from "../agent-timeline-store-types.js";

export const SquadCitationSchema = z
  .object({
    hostId: z.string().min(1),
    agentId: z.string().min(1),
    workspaceId: z.string().min(1),
    title: z.string().max(500),
    sequenceStart: z.number().int().nonnegative(),
    sequenceEnd: z.number().int().nonnegative(),
    timestamp: z.string().min(1),
    excerptSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
  .refine((citation) => citation.sequenceEnd >= citation.sequenceStart);
export type SquadCitation = z.infer<typeof SquadCitationSchema>;
const ModelChoiceSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto") }).strict(),
  z.object({ mode: z.literal("prefer"), binding: z.string().min(1) }).strict(),
  z.object({ mode: z.literal("require"), binding: z.string().min(1) }).strict(),
]);
const ProposedStationSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    name: z.string().trim().min(1).max(80),
    role: z.enum(["maker", "checker"]),
    instructions: z.string().trim().min(1).max(12000),
    authority: z.enum(["read", "network_read", "write", "verify"]),
    binding: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("general") }).strict(),
      z.object({ kind: z.literal("pack_role"), role: z.string().min(1) }).strict(),
    ]),
    checks: z.array(z.string().min(1)),
    modelChoice: ModelChoiceSchema.optional(),
  })
  .strict();
const ProposedTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500),
    executionProfile: z.enum(["software-delivery.v1", "app-maker-checker.v1", "general.v1"]),
    target: z.enum(["new_workspace", "existing_workspace", "pull_request"]),
    defaultModelChoice: ModelChoiceSchema,
    stations: z.array(ProposedStationSchema).max(64),
    dependencies: z
      .array(
        z
          .object({
            from: z.string().min(1),
            to: z.string().min(1),
            condition: z.literal("success"),
          })
          .strict(),
      )
      .max(256),
    layout: z.record(
      z.string(),
      z
        .object({ column: z.number().int().nonnegative(), order: z.number().int().nonnegative() })
        .strict(),
    ),
    limits: z
      .object({
        maxConcurrentStations: z.number().int().positive().max(32),
        stationTimeoutMinutes: z.number().int().positive().max(1440),
      })
      .strict(),
  })
  .strict();
export const SquadProposalInputSchema = z
  .object({
    template: ProposedTemplateSchema,
    citations: z.record(z.string().min(1), z.array(SquadCitationSchema).max(20)).optional(),
  })
  .strict();
type ProposalInput = z.infer<typeof SquadProposalInputSchema>;
type InvokeFactory = (
  method: "factory.template.validate" | "factory.template.save" | "factory.template.list",
  input: unknown,
) => Promise<unknown>;
interface TimelineBoundary {
  appendTimelineItem(
    agentId: string,
    item: { type: "assistant_message"; text: string },
  ): Promise<void>;
  getTimelineRows(agentId: string): Promise<AgentTimelineRow[]>;
}
interface ConfirmationReceipt {
  messageId: string;
  settled: Promise<boolean>;
  finish: (accepted: boolean) => void;
}
interface Proposal {
  template: Record<string, unknown>;
  citations: Record<string, SquadCitation[]>;
  revision: number;
  digest: string;
  phrase: string;
  proposalSeq: number;
  selectionEpoch: number | undefined;
  ownerWorkspaceId: string;
  projectId: string;
  receipt?: ConfirmationReceipt;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => {
        if (a < b) return -1;
        if (a > b) return 1;
        return 0;
      })
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

function formatModel(choice: z.infer<typeof ModelChoiceSchema>): string {
  return choice.mode === "auto" ? "Automatic" : `${choice.mode}: ${choice.binding}`;
}

function formatProposal(input: {
  template: ProposalInput["template"];
  templateId: string;
  citations: Record<string, SquadCitation[]>;
  revision: number;
  digest: string;
  phrase: string;
}): string {
  const { template, citations } = input;
  const lines = [
    `Squad proposal: ${template.name}`,
    `Description: ${template.description || "(none)"}`,
    `Template ID: ${input.templateId} · Proposal revision: ${input.revision}`,
    `Execution profile: ${template.executionProfile} · Target: ${template.target}`,
    `Default model: ${formatModel(template.defaultModelChoice)}`,
    `Limits: ${template.limits.maxConcurrentStations} concurrent stations; ${template.limits.stationTimeoutMinutes} minutes per station`,
  ];
  for (const station of template.stations) {
    const layout = template.layout[station.id];
    lines.push(
      "",
      `Role: ${station.name} (${station.id}; ${station.role})`,
      `Authority: ${station.authority}`,
      `Model: ${station.modelChoice ? formatModel(station.modelChoice) : `${formatModel(template.defaultModelChoice)} (default)`}`,
      `Binding: ${station.binding.kind === "general" ? "general" : `pack role ${station.binding.role}`}`,
      `Checks: ${station.checks.length ? station.checks.join(", ") : "none"}`,
      `Layout: ${layout ? `column ${layout.column}, order ${layout.order}` : "not specified"}`,
      "Instructions:",
      station.instructions,
    );
    for (const citation of citations[station.id] ?? [])
      lines.push(
        `Source: ${citation.title} · ${citation.hostId}/${citation.workspaceId}/${citation.agentId} · sequence ${citation.sequenceStart}–${citation.sequenceEnd} · ${citation.timestamp} · SHA-256 ${citation.excerptSha256}`,
      );
  }
  lines.push("", "Dependencies:");
  if (template.dependencies.length === 0) lines.push("None");
  for (const dependency of template.dependencies)
    lines.push(`${dependency.from} → ${dependency.to} (${dependency.condition})`);
  // Include any layout entries beyond the station rows; validation decides whether they are valid.
  for (const [id, value] of Object.entries(template.layout)) {
    if (!template.stations.some((station) => station.id === id))
      lines.push(`Layout ${id}: column ${value.column}, order ${value.order}`);
  }
  lines.push(
    "",
    `Proposal digest: ${input.digest}`,
    `To save this exact proposal, reply with: ${input.phrase}`,
    "No agents will be started.",
  );
  return lines.join("\n");
}

/** Host-owned, ephemeral draft service. Only session message ingress can mint receipts. */
export class SquadProposalService {
  private readonly proposals = new Map<string, Proposal>();
  private readonly revisions = new Map<string, number>();
  private readonly citationSets = new Map<string, Set<string>>();
  private readonly citationSelectionEpochs = new Map<string, number>();
  private readonly citationSelectionIds = new Map<string, string>();
  private readonly citationSelectionExpiries = new Map<string, number>();
  private readonly citationSelectionRequiresResolution = new Set<string>();
  private readonly queues = new Map<string, Promise<unknown>>();
  constructor(
    private readonly timeline: TimelineBoundary,
    private readonly invokeFactory: InvokeFactory,
    private readonly verifyModels: (
      agentId: string,
      template: Record<string, unknown>,
    ) => Promise<void>,
    private readonly resolveOwner: (
      agentId: string,
    ) => Promise<{ workspaceId: string; projectId: string }>,
  ) {}

  /** Reserve a new UI selection before asynchronous source verification. */
  beginCitationSelection(agentId: string, selectionId?: string): number {
    if (this.citationSets.get(agentId)?.size) this.citationSelectionRequiresResolution.add(agentId);
    const epoch = (this.citationSelectionEpochs.get(agentId) ?? 0) + 1;
    this.citationSelectionEpochs.set(agentId, epoch);
    this.citationSets.delete(agentId);
    this.citationSelectionExpiries.delete(agentId);
    if (selectionId) this.citationSelectionIds.set(agentId, selectionId);
    else this.citationSelectionIds.delete(agentId);
    return epoch;
  }

  /** Cancel only the selection owned by this request, including an in-flight one. */
  clearCitationSelectionIfOwned(agentId: string, selectionId: string): void {
    this.expireCitationSelection(agentId);
    if (this.citationSelectionIds.get(agentId) === selectionId) {
      // Cancellation is not an explicit clear of any prior expired selection.
      const requiresResolution = this.citationSelectionRequiresResolution.has(agentId);
      this.beginCitationSelection(agentId);
      if (!requiresResolution) this.citationSelectionRequiresResolution.delete(agentId);
    }
  }

  /** Only interactive UI ingress may register a successfully verified selection. */
  authorizeSelectedCitations(
    agentId: string,
    epoch: number,
    citations: readonly SquadCitation[],
  ): void {
    if (this.citationSelectionEpochs.get(agentId) !== epoch)
      throw new Error("History selection changed; try again");
    this.citationSets.set(
      agentId,
      new Set(citations.map((item) => canonical(SquadCitationSchema.parse(item)))),
    );
    this.citationSelectionRequiresResolution.delete(agentId);
    if (citations.length > 0)
      this.citationSelectionExpiries.set(agentId, Date.now() + 30 * 60 * 1000);
  }

  /** Bound abandoned selections even when their UI disconnects before cleanup. */
  private expireCitationSelection(agentId: string): void {
    const expiry = this.citationSelectionExpiries.get(agentId);
    if (expiry !== undefined && Date.now() >= expiry) this.beginCitationSelection(agentId);
  }

  private async serial<T>(agentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(agentId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(operation);
    this.queues.set(agentId, next);
    try {
      return await next;
    } finally {
      if (this.queues.get(agentId) === next) this.queues.delete(agentId);
    }
  }

  private async validate(template: Record<string, unknown>): Promise<void> {
    const result = await this.invokeFactory("factory.template.validate", { template });
    const schema = z
      .object({
        ok: z.boolean(),
        message: z.string().nullable(),
        validation: z
          .object({
            valid: z.boolean(),
            runnable: z.boolean(),
            issues: z.array(z.object({ code: z.string(), message: z.string() }).passthrough()),
          })
          .passthrough(),
      })
      .passthrough();
    const parsed = schema.parse(result);
    if (!parsed.ok || !parsed.validation.valid || !parsed.validation.runnable)
      throw new Error(
        parsed.message ??
          (parsed.validation.issues.map((issue) => issue.message).join("; ") ||
            "Template validation failed"),
      );
    const uncertain = parsed.validation.issues.find(
      (issue) =>
        issue.code === "provider_catalog_incomplete" ||
        issue.code === "preferred_binding_unavailable",
    );
    if (uncertain) throw new Error(uncertain.message);
  }

  async propose(
    agentId: string,
    rawInput: unknown,
  ): Promise<{
    revision: number;
    digest: string;
    phrase: string;
    template: Record<string, unknown>;
    citations: Record<string, SquadCitation[]>;
  }> {
    this.proposals.delete(agentId); // Any attempted revision invalidates an earlier approval.
    return this.serial(agentId, async () => {
      const input: ProposalInput = SquadProposalInputSchema.parse(rawInput);
      const citations = input.citations ?? {};
      this.assertCitations(agentId, { template: input.template, citations });
      const selectionEpoch = this.citationSelectionEpochs.get(agentId);
      const owner = await this.resolveOwner(agentId);
      const template: Record<string, unknown> = {
        ...input.template,
        projectScope: { projectId: owner.projectId },
        ...(Object.keys(citations).length ? { roleCitations: citations } : {}),
        schemaVersion: 1,
        id: `squad-${randomUUID()}.v1`,
        revision: 0,
        origin: { kind: "user" },
      };
      await this.validate(template);
      await this.verifyModels(agentId, template);
      const revision = (this.revisions.get(agentId) ?? 0) + 1;
      this.revisions.set(agentId, revision);
      const digest = createHash("sha256")
        .update(canonical({ template, citations, revision, agentId }))
        .digest("hex");
      const phrase = `CONFIRM SQUAD ${randomBytes(8).toString("hex").toUpperCase()}`;
      const display = formatProposal({
        template: input.template,
        templateId: String(template.id),
        citations,
        revision,
        digest,
        phrase,
      });
      const rows = await this.timeline.getTimelineRows(agentId);
      this.assertCitations(agentId, { template, citations });
      if (this.citationSelectionEpochs.get(agentId) !== selectionEpoch)
        throw new Error("The history selection changed; revise the proposal");
      const proposalSeq = rows.at(-1)?.seq ?? 0;
      const proposal = {
        template,
        citations,
        revision,
        digest,
        phrase,
        proposalSeq,
        selectionEpoch,
        ownerWorkspaceId: owner.workspaceId,
        projectId: owner.projectId,
      };
      this.proposals.set(agentId, proposal);
      try {
        await this.timeline.appendTimelineItem(agentId, {
          type: "assistant_message",
          text: display,
        });
      } catch (error) {
        if (this.proposals.get(agentId) === proposal) this.proposals.delete(agentId);
        throw error;
      }
      return { revision, digest, phrase, template, citations };
    });
  }

  /** Called only by interactive session ingress, never by an agent tool. */
  beginInteractiveMessage(
    agentId: string,
    text: string,
    messageId: string | undefined,
  ): ((accepted: boolean) => void) | undefined {
    const proposal = this.proposals.get(agentId);
    if (!proposal) return undefined;
    if (text.trim() !== proposal.phrase) {
      proposal.receipt?.finish(false);
      delete proposal.receipt;
      return undefined;
    }
    if (!messageId || proposal.receipt) return undefined;
    let finish!: (accepted: boolean) => void;
    const settled = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    proposal.receipt = { messageId, settled, finish };
    return finish;
  }

  private matchesSavedTemplate(candidate: unknown, expected: Record<string, unknown>): boolean {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return false;
    const record = candidate as Record<string, unknown>;
    return record.revision === 1 && canonical({ ...record, revision: 0 }) === canonical(expected);
  }

  private async saveOrRecover(template: Record<string, unknown>): Promise<unknown> {
    let failure: unknown;
    try {
      const output = await this.invokeFactory("factory.template.save", { template });
      const result = z
        .object({
          ok: z.boolean(),
          message: z.string().nullable(),
          template: z.unknown().optional(),
        })
        .passthrough()
        .parse(output);
      if (result.ok && this.matchesSavedTemplate(result.template, template)) return output;
      failure = new Error(result.message ?? "Factory returned an unexpected saved template");
    } catch (error) {
      failure = error;
    }
    try {
      const listing = z
        .object({
          ok: z.boolean(),
          templates: z.array(z.object({ template: z.unknown() }).passthrough()),
        })
        .passthrough()
        .parse(await this.invokeFactory("factory.template.list", {}));
      if (listing.ok) {
        const entry = listing.templates.find(
          ({ template: item }) =>
            item && typeof item === "object" && "id" in item && item.id === template.id,
        );
        if (entry && this.matchesSavedTemplate(entry.template, template))
          return { ok: true, message: null, template: entry.template };
      }
    } catch {
      /* Keep the original save failure; retries use the same template ID. */
    }
    throw failure instanceof Error ? failure : new Error("Could not save the squad");
  }

  private async assertOwner(agentId: string, proposal: Proposal): Promise<void> {
    const owner = await this.resolveOwner(agentId);
    if (owner.workspaceId !== proposal.ownerWorkspaceId || owner.projectId !== proposal.projectId)
      throw new Error("The chat's project changed; revise the proposal");
  }

  private async assertUserReceipt(
    agentId: string,
    proposal: Proposal,
    receipt: ConfirmationReceipt,
  ): Promise<void> {
    const rows = await this.timeline.getTimelineRows(agentId);
    const lastUser = rows.findLast((row) => row.item.type === "user_message");
    if (
      !lastUser ||
      lastUser.seq <= proposal.proposalSeq ||
      lastUser.item.type !== "user_message" ||
      lastUser.item.clientMessageId !== receipt.messageId ||
      lastUser.item.text.trim() !== proposal.phrase
    ) {
      if (proposal.receipt === receipt) delete proposal.receipt;
      throw new Error("Confirmation was not found in this chat's user timeline");
    }
  }

  private assertCitations(
    agentId: string,
    proposal: Pick<Proposal, "template" | "citations">,
  ): void {
    this.expireCitationSelection(agentId);
    if (this.citationSelectionRequiresResolution.has(agentId))
      throw new Error(
        "History selection expired or changed; select history again or explicitly clear history selection before revising the proposal",
      );
    const authorized = this.citationSets.get(agentId) ?? new Set();
    const stations = Array.isArray(proposal.template.stations) ? proposal.template.stations : [];
    const stationIds = new Set(
      stations.flatMap((station: unknown) =>
        station && typeof station === "object" && "id" in station && typeof station.id === "string"
          ? [station.id]
          : [],
      ),
    );
    if (Object.keys(proposal.citations).some((id) => !stationIds.has(id)))
      throw new Error("Citation refers to an unknown station");
    if (authorized.size > 0 && [...stationIds].some((id) => !proposal.citations[id]?.length))
      throw new Error(
        "Every proposed role must cite at least one selected history excerpt; clear history selection to make an unrelated proposal",
      );
    if (
      Object.values(proposal.citations)
        .flat()
        .some((citation) => !authorized.has(canonical(citation)))
    )
      throw new Error(
        "History citation was not selected by the user for this chat; select history again and revise the proposal",
      );
  }

  async confirm(agentId: string, digest: string): Promise<unknown> {
    return this.serial(agentId, async () => {
      const proposal = this.proposals.get(agentId);
      if (!proposal || proposal.digest !== digest || !proposal.receipt)
        throw new Error("No matching user confirmation for the latest proposal");
      const receipt = proposal.receipt;
      if (!(await receipt.settled)) {
        if (proposal.receipt === receipt) delete proposal.receipt;
        throw new Error("The confirmation message was not accepted");
      }
      if (proposal.receipt !== receipt)
        throw new Error("The confirmation was superseded by another message");
      const selectionEpoch = this.citationSelectionEpochs.get(agentId);
      await this.assertOwner(agentId, proposal);
      await this.assertUserReceipt(agentId, proposal, receipt);
      this.assertCitations(agentId, proposal);
      if (selectionEpoch !== proposal.selectionEpoch)
        throw new Error("The history selection changed; revise the proposal");
      await this.validate(proposal.template);
      await this.verifyModels(agentId, proposal.template);
      await this.assertOwner(agentId, proposal);
      this.assertCitations(agentId, proposal);
      if (this.proposals.get(agentId) !== proposal || proposal.receipt !== receipt)
        throw new Error("The proposal or confirmation has changed");
      if (this.citationSelectionEpochs.get(agentId) !== selectionEpoch)
        throw new Error("The history selection has changed; revise the proposal");
      const saved = await this.saveOrRecover(proposal.template);
      this.proposals.delete(agentId);
      this.citationSets.delete(agentId);
      return saved;
    });
  }
}
