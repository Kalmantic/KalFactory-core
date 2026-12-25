import type { CapturedPage, DesignChange, DesignOption } from "./model.js";

const VAGUE = /^(submit|ok|okay|click here|go|continue|next)$/i;
const CHROME = /^(read more|solutions|resources|company|stories|log in|sign in|menu)$/i;

function actionLabel(buttons: string[]): string {
  const labels = buttons
    .filter((label) => !label.includes("\n"))
    .map((label) =>
      label
        .trim()
        .replace(/[→>]+$/g, "")
        .trim(),
    );
  const preferred = labels.find((text) => /request a demo|get started|sign up|upload/i.test(text));
  if (preferred) return preferred;
  // Menu rows wrap onto a second line. A page action is a short single label.
  const named = labels.find((text) => text.length > 0 && text.length <= 32 && !CHROME.test(text));
  return named || labels[0] || "the main action";
}

function option(id: string, title: string, rationale: string, detail: string): DesignOption {
  return { id, title, rationale, detail };
}

/** Three changes. None is selected until the person picks one. */
export function chooseDesignChange(pages: CapturedPage[]): DesignChange {
  const home = pages.find((page) => !page.loggedIn) ?? pages[0];
  // The document title is often a long SEO string. The heading is what the person saw.
  const title = home?.headings[0] || home?.title || "this page";
  const vague = home?.buttons.find((label) => VAGUE.test(label.trim()));
  const primary = actionLabel(home?.buttons ?? []);
  const signup = /sign up|create (an )?account|get started/i.test(
    `${home?.title ?? ""} ${home?.buttons.join(" ")} ${home?.headings.join(" ")}`,
  );
  const outcome = signup
    ? "You can start as soon as the account exists."
    : "You can take the next step on this page.";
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
      `Under the main action on ${title}, add one sentence: “${outcome}”`,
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
