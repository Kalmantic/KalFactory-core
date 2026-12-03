import { useAddProjectFlowStore, type OpenAddProjectInput } from "@/stores/add-project-flow-store";

export function useOpenAddProject(): (input?: OpenAddProjectInput) => void {
  return useAddProjectFlowStore((state) => state.open);
}
