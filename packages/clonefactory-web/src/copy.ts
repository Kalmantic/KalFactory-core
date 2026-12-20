/**
 * All copy for "How we'd do this for real" lives here so Rajan can edit it.
 * The offer line needs his approval. The CTA needs his copy.
 */

/** TODO-copy-approval-Rajan */
export const OFFER_LINE =
  "Six months of competitor-gap software built in one, then we run it the first time, operate it, and give it to your team.";

/** TODO-copy-from-Rajan */
export const CTA_LABEL = "Want us to build this for real?";

export const PLAN_COPY = {
  title: "How we'd do this for real",
  offer: OFFER_LINE,
  buildTitle: "Build",
  buildLead:
    "The same nine people who just cloned this site would build the real product, in the Architect's order.",
  setupTitle: "Set up",
  setupLead: "We set up a software factory for you.",
  setupItems: [
    "Your own private repo.",
    "The nine team roles, each with the persona they think like.",
    "Tests from the Tester, Kent Beck.",
    "Verification gates from the Verifier, Margaret Hamilton.",
    "A bug watch on the run logs.",
    "It runs on your cloud or your machines.",
  ],
  operateTitle: "Operate",
  operateLead: "We run it for you.",
  operateBody: "KFS operates the first runs, then hands it over to your team.",
  timeline: [
    {
      step: "1",
      title: "We run the first builds",
      detail: "KFS operates the factory for the first runs.",
    },
    {
      step: "2",
      title: "We hand it over",
      detail: "Docs, access, a team walkthrough, then your team running it with us watching.",
    },
    {
      step: "3",
      title: "It is fully yours",
      detail: "Your team runs the factory without us.",
    },
  ],
  unknownOwner: "to scope with you",
  owners: {
    researcher: "Researcher April Dunford owns the research.",
    interviewer: "Interviewer Rob Fitzpatrick owns the interviews.",
    pm: "PM Jason Cohen owns the brief.",
    designer: "Designer Julie Zhuo owns the page designs.",
    architect: "Architect Martin Fowler owns the plan.",
    frontend: "Frontend Boris Cherny owns the pages.",
    backend: "Backend Boris Cherny owns the data and APIs.",
    tester: "Tester Kent Beck owns the tests.",
    verifier: "Verifier Margaret Hamilton signs off.",
  },
  cta: CTA_LABEL,
  thanksTitle: "Thank you",
  thanksBody: "We saved your request on this machine. No email was sent.",
} as const;
