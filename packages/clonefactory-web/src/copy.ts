/**
 * All copy for "How we'd do this for real" lives here so Rajan can edit it.
 * Placeholders in braces are filled from this run's estimate. Do not add new numbers here.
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
  // Filled from the estimate: pages, feature names, person-weeks, calendar weeks, factory time.
  numbers:
    "This estimate covers {pages} pages: {pageNames}. The parts of work are {featureNames}. A normal team is {personWeeks} person-weeks, or {calendarWeeks} calendar weeks for {teamSize}. This factory run took {factory}.",
  buildTitle: "Build",
  buildLead:
    "The same nine people who just cloned this site would build the real product, in the Architect's order.",
  stagesLead: "The nine people, in order, applied to this clone:",
  stages: [
    "Researcher April Dunford owns the research.",
    "Interviewer Rob Fitzpatrick owns the interviews.",
    "PM Jason Cohen owns the brief.",
    "Designer Julie Zhuo owns the page designs.",
    "Architect Martin Fowler owns the plan.",
    "Frontend Boris Cherny owns the pages.",
    "Backend Boris Cherny owns the data and APIs.",
    "Tester Kent Beck owns the tests.",
    "Verifier Margaret Hamilton signs off.",
  ],
  orderLead: "What gets built, in the Architect's order:",
  setupTitle: "Set up",
  setupLead: "We set up a software factory for you.",
  setupNumbers:
    "We set this factory up for the {pages} pages in this estimate, at {personWeeks} person-weeks and {calendarWeeks} calendar weeks for {teamSize}.",
  rolesLead: "The nine team roles, each with the persona they think like:",
  roles: [
    "Researcher · April Dunford",
    "Interviewer · Rob Fitzpatrick",
    "PM · Jason Cohen",
    "Designer · Julie Zhuo",
    "Architect · Martin Fowler",
    "Frontend · Boris Cherny",
    "Backend · Boris Cherny",
    "Tester · Kent Beck",
    "Verifier · Margaret Hamilton",
  ],
  setupItems: [
    "Your own private repo.",
    "Tests from the Tester, Kent Beck.",
    "Verification gates from the Verifier, Margaret Hamilton.",
    "A bug watch on the run logs.",
    "It runs on your cloud or your machines.",
  ],
  operateTitle: "Operate",
  operateLead: "We run it for you.",
  operateBody: "KFS operates the first runs, then hands it over to your team.",
  operateNumbers:
    "The first runs cover the same {pages} pages. The estimate already shown is {personWeeks} person-weeks and {calendarWeeks} calendar weeks. This factory run took {factory}.",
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
    frontend:
      "Designer Julie Zhuo owns the page designs. Frontend Boris Cherny owns the pages. Verifier Margaret Hamilton signs off.",
    backend: "Backend Boris Cherny owns the data and APIs. Verifier Margaret Hamilton signs off.",
    tester: "Tester Kent Beck owns the tests.",
    verifier: "Verifier Margaret Hamilton signs off.",
  },
  cta: CTA_LABEL,
  thanksTitle: "Thank you",
  thanksBody: "We saved your request on this machine. No email was sent.",
} as const;
