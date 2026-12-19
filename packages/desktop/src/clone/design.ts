import type { CapturedPage, DesignChange, DesignOption } from "./model.js";

const VAGUE = /^(submit|ok|okay|click here|go|continue|next)$/i;

function option(id: string, title: string, rationale: string, detail: string): DesignOption {
  return { id, title, rationale, detail };
}

/** Three changes. None is selected until the person picks one. */
export function chooseDesignChange(pages: CapturedPage[]): DesignChange {
  const home = pages.find((page) => !page.loggedIn) ?? pages[0];
  const title = home?.title || "this page";
  const vague = home?.buttons.find((label) => VAGUE.test(label.trim()));
  const primary = home?.buttons[0] ?? "the main action";
  const options = [
    option(
      "label",
      vague ? `Say what “${vague}” does` : "Name the outcome on the action",
      "A vague label makes the customer guess what happens next.",
      vague
        ? `On ${title}, the action labeled “${vague}” becomes “Create your account”.`
        : `On ${title}, “${primary}” names the result of pressing it.`,
    ),
    option(
      "primary",
      "Keep one primary action",
      "Two filled actions ask for a choice before the product is clear.",
      `On ${title}, “${primary}” stays the only filled action. The other actions become quiet text links.`,
    ),
    option(
      "sentence",
      "State the outcome beside the action",
      "The page names the product and not what the customer has after they act.",
      `Under the main action on ${title}, add one sentence: “You can start as soon as the account exists.”`,
    ),
  ];
  const first = options[0]!;
  return {
    title: first.title,
    reason: first.rationale,
    detail: first.detail,
    options,
    selectedId: null,
  };
}
