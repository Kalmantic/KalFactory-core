import type { CapturedPage, DesignChange } from "./model.js";

const VAGUE = /^(submit|ok|okay|click here|go|continue|next)$/i;

/** One change, stated so a person can approve it before anything is built. */
export function chooseDesignChange(pages: CapturedPage[]): DesignChange {
  const home = pages.find((page) => !page.loggedIn) ?? pages[0];
  const title = home?.title || "this page";
  const vague = home?.buttons.find((label) => VAGUE.test(label.trim()));
  if (vague) {
    return {
      title: `Say what “${vague}” does`,
      reason: "A vague label makes the customer guess the outcome.",
      detail: `On ${title}, the action labeled “${vague}” becomes “Create your account”. Nothing else on the page changes.`,
    };
  }
  if ((home?.buttons.length ?? 0) > 1) {
    const primary = home?.buttons[0] ?? "the main action";
    return {
      title: "Keep one primary action",
      reason: "Two filled actions ask for a choice before the product is clear.",
      detail: `On ${title}, “${primary}” stays the only filled action. The other actions become quiet text links.`,
    };
  }
  return {
    title: "State the outcome beside the action",
    reason: "The page names the product and not what the customer has after they act.",
    detail: `Under the main action on ${title}, add one sentence: “You can start as soon as the account exists.”`,
  };
}
