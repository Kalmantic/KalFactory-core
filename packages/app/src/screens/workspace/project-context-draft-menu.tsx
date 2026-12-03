import React, { useCallback } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { ProjectContextDraftKind } from "./project-context-draft";

interface ProjectContextDraftMenuProps {
  planLabel: string;
  reportLabel: string;
  onCreateProjectDraft(kind: ProjectContextDraftKind): void;
}

/** The project actions shared by the wide New tab menu and its overflow copy. */
export function ProjectContextDraftMenuItems({
  planLabel,
  reportLabel,
  onCreateProjectDraft,
}: ProjectContextDraftMenuProps) {
  const createPlan = useCallback(() => onCreateProjectDraft("plan"), [onCreateProjectDraft]);
  const createReport = useCallback(() => onCreateProjectDraft("report"), [onCreateProjectDraft]);

  return (
    <>
      <DropdownMenuItem testID="workspace-new-tab-menu-project-plan" onSelect={createPlan}>
        {planLabel}
      </DropdownMenuItem>
      <DropdownMenuItem testID="workspace-new-tab-menu-project-report" onSelect={createReport}>
        {reportLabel}
      </DropdownMenuItem>
    </>
  );
}
