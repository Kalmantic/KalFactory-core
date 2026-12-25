/**
 * All CloneFactory screen copy lives here so Rajan can edit it.
 * The offer line still needs his approval. The CTA is approved.
 */

/** TODO-copy-approval-Rajan */
export const OFFER_LINE =
  "Six months of competitor-gap software built in one, then we run it the first time, operate it, and give it to your team.";

export const CTA_LABEL = "Want us to build this for real?";

export const APP_COPY = {
  brand: "CloneFactory",
  inputTitle: "What should we clone?",
  inputLead: "Paste a public page. We will clone what we can see, then estimate the work.",
  urlLabel: "Public page",
  noteLabel: "Optional note",
  notePlaceholder: "their onboarding flow",
  companyLabel: "Your company site",
  emailLabel: "Work email",
  start: "Start the clone",
  busyTitle: "The factory is busy",
  busyBody: "We'll email you. Your request is saved.",
  badgeFallback: "Waiting for the factory",
  limitTitle: "The factory is paused",
  buildTitle: "The team is working",
  buildLead: "Watch each person take a turn. There is nothing for you to do yet.",
  originalLabel: "Original",
  cloneLabel: "Clone",
  previewEmpty: "The clone is still growing.",
  matchPending: "The Verifier will compare the clone to the original.",
  pagesPicked: "Pages picked",
  modelFallback:
    "Antigravity is not signed in, and no model is reachable. The team will use plain notes and still build the clone.",
  estimateKicker: "Estimate",
  estimateTitle: "Estimate",
  builtTitle: "What was built",
  personWeeksLabel: "Normal team",
  personWeeksUnit: "person-weeks",
  calendarLabel: "Calendar",
  calendarUnit: "calendar weeks",
  factoryLabel: "This factory run",
  breakdownTitle: "Architect's breakdown",
  breakdownPart: "Part",
  breakdownEffort: "Effort",
  breakdownWhy: "What was seen",
  unknownTitle: "Unknown",
  nextPlan: "See how we'd do this for real",
  plan: {
    title: "How we'd do this for real",
    offer: OFFER_LINE,
    numbers:
      "{pages} pages · {personWeeks} person-weeks · {calendarWeeks} calendar weeks · {factory}",
    buildTitle: "Build",
    buildLead: "These parts, in the Architect's order.",
    setupTitle: "Set up",
    setupItems: [
      "Your own private repo.",
      "The nine team roles, from Researcher to Verifier.",
      "Tests from the Tester, and gates from the Verifier.",
      "A bug watch on the run logs.",
      "It runs on your cloud or your machines.",
    ],
    operateTitle: "Operate",
    operateLead: "We run it for you.",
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
      { step: "3", title: "It is fully yours", detail: "Your team runs the factory without us." },
    ],
    unknownOwner: "To scope with you",
    owners: {
      researcher: "Researcher",
      interviewer: "Interviewer",
      pm: "PM",
      designer: "Designer",
      architect: "Architect",
      frontend: "Frontend",
      backend: "Backend",
      tester: "Tester",
      verifier: "Verifier",
    },
    cta: CTA_LABEL,
  },
  thanksTitle: "Thank you",
  thanksBody: "We saved your request on this machine. No email was sent.",
} as const;

export const PLAN_COPY = APP_COPY.plan;
