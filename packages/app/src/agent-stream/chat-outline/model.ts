import type { AgentTimelinePromptIndexPayload } from "@openkals/client/internal/daemon-client";

export type ChatOutlinePrompt = AgentTimelinePromptIndexPayload["prompts"][number];

export function shouldAcceptPromptIndexEpoch(
  timelineEpoch: string | null,
  indexEpoch: string,
): boolean {
  return timelineEpoch === null || timelineEpoch === indexEpoch;
}

/** Below this a pane is too narrow for a rail beside the transcript: scrolling is enough. */
export const OUTLINE_MIN_PANEL_WIDTH = 560;
/** From this width the centred 820 column already clears the rail on its own. */
export const OUTLINE_ROOMY_PANEL_WIDTH = 918;
/**
 * How far the transcript moves right on a pane narrower than that, so its text starts past the
 * rail (the rail ends 44 from the edge; the text otherwise starts at 24).
 */
export const OUTLINE_TRANSCRIPT_INSET = 28;

export interface ChatOutlineLayout {
  rail: boolean;
  inset: number;
}

/**
 * Whether a pane of this width shows the rail, and how far the transcript moves to make room.
 * The rail used to hide below the roomy width, which hid it in every pane beside a sidebar or a
 * side panel; now the transcript makes room instead.
 */
export function chatOutlineLayout(panelWidth: number | null): ChatOutlineLayout {
  if (panelWidth === null || panelWidth < OUTLINE_MIN_PANEL_WIDTH) return { rail: false, inset: 0 };
  if (panelWidth >= OUTLINE_ROOMY_PANEL_WIDTH) return { rail: true, inset: 0 };
  return { rail: true, inset: OUTLINE_TRANSCRIPT_INSET };
}

/**
 * Slots further than this from the pointer keep their resting size, so a long rail
 * magnifies a local band instead of swelling the whole column.
 */
export const OUTLINE_MAGNIFY_RADIUS = 3;

/**
 * Dock-style falloff: 1 under the pointer, easing to 0 at the radius. The raised cosine
 * has no corner at either end, so sweeping the rail reads as one bulge travelling with
 * the pointer rather than a band switching on and off.
 */
export function promptTickMagnification(slotDistance: number): number {
  const distance = Math.abs(slotDistance);
  if (!Number.isFinite(distance) || distance >= OUTLINE_MAGNIFY_RADIUS) {
    return 0;
  }
  return (1 + Math.cos((Math.PI * distance) / OUTLINE_MAGNIFY_RADIUS)) / 2;
}

/**
 * The prompt whose turn the reader is inside: the last indexed prompt at or before the
 * timeline position under the top of the viewport. It reads the complete daemon index,
 * so a prompt outside the loaded window still lights up while its turn is on screen.
 */
export function resolveActivePromptSeq(
  prompts: readonly ChatOutlinePrompt[],
  anchorSeq: number | null,
): number | null {
  if (anchorSeq === null) {
    return null;
  }
  let activeSeq: number | null = null;
  for (const prompt of prompts) {
    if (prompt.seq > anchorSeq) {
      break;
    }
    activeSeq = prompt.seq;
  }
  return activeSeq;
}

export interface ActivePromptSource {
  subscribe: (listener: () => void) => () => void;
  getActiveSeq: () => number | null;
}

export interface ActivePromptPublisher extends ActivePromptSource {
  publish: (seq: number | null) => void;
}

/**
 * The transcript reports its reading position on every scroll frame, far more often than
 * it re-renders. Keeping the active prompt outside React lets the rail subscribe to it
 * without dragging the transcript through a render on each frame.
 */
export function createActivePromptPublisher(): ActivePromptPublisher {
  const listeners = new Set<() => void>();
  let activeSeq: number | null = null;
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getActiveSeq: () => activeSeq,
    publish(seq) {
      if (seq === activeSeq) {
        return;
      }
      activeSeq = seq;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}
