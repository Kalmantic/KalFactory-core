import type { ActivePromptSource, ChatOutlineLayout, ChatOutlinePrompt } from "./model";

export interface ChatOutlineRailProps {
  prompts: ChatOutlinePrompt[];
  activePrompt: ActivePromptSource;
  onJumpToPrompt: (seq: number) => void;
  /** The pane's rail and transcript inset, for the view to move the transcript clear of it. */
  onLayoutChange?: (layout: ChatOutlineLayout) => void;
}

// The outline is a wide-layout pointer affordance. Native navigates the transcript by
// scrolling, so there is no rail to render.
export function ChatOutlineRail(_props: ChatOutlineRailProps): null {
  return null;
}
