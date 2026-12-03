import type { DraftInput } from "@/stores/draft-store";

export type ProjectContextDraftKind = "plan" | "report";

const PROJECT_CONTEXT = "Use the current workspace as the project context.";

const promptByKind: Record<ProjectContextDraftKind, string> = {
  plan: "Create an implementation plan for this project. Inspect the codebase and documentation first. State the scope, approach, likely files, validation, and open questions. Do not modify files yet.",
  report:
    "Create a concise project progress report in chat first. Limit the entire first response to 300–500 words including the format question; do not append a detailed report until the user asks. Use four short sections: status, progress, verification and blockers, next step. Inspect the codebase, current working tree, recent commits, and available project plan, Factory state, test results, and Maker and Checker feedback. Cover completed, in progress, blocked, and next work, delivery milestones, relevant risks, and necessary user decisions without repeating the same evidence in multiple sections. Use Factory records bound to this workspace; treat other or unbound records as separate history, not this run. A completed station or accepted Checker verdict does not prove independent review or final delivery. Flag conflicting receipts and decisions as unresolved; never recommend bypassing a failed gate based on a stale decision. Check the approved workflow's required gates before calling an optional or inapplicable diagnostic a delivery blocker; if requirements cannot be established, label applicability unverified. Link supporting files or evidence and distinguish verified results from unverified claims. Use exact verified links, not guessed URLs or placeholder paths. Do not invent completion percentages, dates, or progress when evidence is missing. After presenting the report, ask whether the user would like a presentation, an Excel spreadsheet, or discuss it in chat. Wait for the user's choice before creating an export. Do not modify project files or start, stop, or steer Factory agents while gathering the report. Do not rerun tests or launch background servers; use existing evidence and label checks not rerun.",
};

/** Shared prompt content for the project-plan draft and progress-report action. */
export function buildProjectContextDraft(kind: ProjectContextDraftKind): DraftInput {
  return {
    text: `${kind === "report" ? "Project progress report" : "Project plan"}\n\n${PROJECT_CONTEXT}\n\n${promptByKind[kind]}`,
    attachments: [],
  };
}
