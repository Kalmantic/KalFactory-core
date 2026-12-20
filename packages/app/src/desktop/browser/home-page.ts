import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { normalizeBrowserUrl } from "./store/state";

/** What a new browser tab opens when nothing asked for a page. */
export const DEFAULT_BROWSER_HOME_PAGE = "https://www.kalmantic.com/kalfactory";
export const BLANK_BROWSER_PAGE = "about:blank";

interface BrowserHomePageState {
  /** null: the default page. "": a blank page. Anything else: that page. */
  homePage: string | null;
  setHomePage: (homePage: string | null) => void;
}

// Its own key, not a field of the app settings: those are one strict object, and a new field
// there would clear every setting for anyone who goes back to an older app.
const PersistedBrowserHomePageSchema = z.object({ homePage: z.string().nullable().optional() });

export const useBrowserHomePageStore = create<BrowserHomePageState>()(
  persist(
    (set) => ({
      homePage: null,
      setHomePage: (homePage) => set({ homePage }),
    }),
    {
      name: "browser-home-page",
      storage: createValidatedPersistStorage(AsyncStorage, PersistedBrowserHomePageSchema),
      partialize: (state) => ({ homePage: state.homePage }),
    },
  ),
);

export function resolveBrowserHomePage(homePage: string | null | undefined): string {
  if (homePage === null || homePage === undefined) return DEFAULT_BROWSER_HOME_PAGE;
  if (!homePage.trim()) return BLANK_BROWSER_PAGE;
  return normalizeBrowserUrl(homePage);
}

export function currentBrowserHomePage(): string {
  return resolveBrowserHomePage(useBrowserHomePageStore.getState().homePage);
}
