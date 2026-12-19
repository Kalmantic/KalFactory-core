import { z } from "zod";

import type { DesktopCommandHandler } from "../settings/desktop-settings-commands.js";
import { classifyBlock } from "./block.js";
import {
  hidePane,
  paneBack,
  paneReload,
  paneSnapshot,
  popOutPane,
  readPanePage,
  selectPaneTab,
  setPaneBounds,
  showPane,
} from "./pane.js";

const UrlSchema = z.object({ url: z.string().url() });
const BoundsSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
const TabSchema = z.object({ id: z.string().min(1) });

export function createPaneHandlers(): Record<string, DesktopCommandHandler> {
  return {
    clone_pane_show: async (args) => {
      const parsed = UrlSchema.parse(args ?? {});
      return showPane(parsed.url);
    },
    clone_pane_bounds: (args) => setPaneBounds(BoundsSchema.parse(args ?? {})),
    clone_pane_tab: (args) => selectPaneTab(TabSchema.parse(args ?? {}).id),
    clone_pane_back: () => paneBack(),
    clone_pane_reload: () => paneReload(),
    clone_pane_popout: () => {
      popOutPane();
      return paneSnapshot();
    },
    clone_pane_hide: () => {
      hidePane();
      return { attached: false };
    },
    clone_pane_status: () => paneSnapshot(),
    clone_pane_check: async () => {
      const page = await readPanePage();
      const block = classifyBlock({
        title: page.title,
        text: page.text,
        url: page.url,
        status: null,
        headings: [],
      });
      return { blocked: Boolean(block), title: page.title, url: page.url };
    },
  };
}
