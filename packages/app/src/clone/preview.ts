export interface LinePage {
  name: string;
  title: string;
  loggedIn: boolean;
  screenshot: string | null;
}

export interface LineRole {
  id:
    | "researcher"
    | "interviewer"
    | "pm"
    | "designer"
    | "architect"
    | "frontend"
    | "backend"
    | "tester"
    | "verifier";
  name: string;
  role: string;
  prompt: string;
  doing?: string;
  artifact?: string;
}

export interface LineDesignOption {
  id: string;
  title: string;
  rationale: string;
  detail: string;
  after: string | null;
}

export interface LineDesign {
  title: string;
  reason: string;
  detail: string;
  options: LineDesignOption[];
  selectedId: string | null;
}

export interface LineCompare {
  name: string;
  original: string;
  clone: string;
  delta: number | null;
}

export interface LineRun {
  id: string;
  url: string;
  stage: "setup" | "login" | "capture" | "design" | "build" | "verify" | "done";
  status: "running" | "paused" | "passed" | "failed";
  checkpoint: "login" | "design" | "verify" | "blocked" | null;
  pause: string | null;
  pages: LinePage[];
  design: LineDesign | null;
  team: LineRole[];
  compares: LineCompare[];
  report: string | null;
  error: string | null;
  bugUrl: string | null;
  localUrl: string | null;
}

function frame(label: string, fill: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="100%" height="100%" fill="${fill}"/><text x="24" y="48" font-family="sans-serif" font-size="20">${label}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function team(url: string, detail: string): LineRole[] {
  const shared = `Site: ${url}\nOne design change: ${detail}\nThis clone stays on the local machine. Do not publish the original brand assets.`;
  return [
    {
      id: "researcher",
      name: "April Dunford",
      role: "Researcher",
      prompt: `${shared}\nResearch the alternatives and the market category.`,
    },
    {
      id: "interviewer",
      name: "Rob Fitzpatrick",
      role: "Interviewer",
      prompt: `${shared}\nWrite a Mom Test guide. Label simulated interviews as simulated.`,
    },
    {
      id: "pm",
      name: "Jason Cohen",
      role: "PM",
      prompt: `${shared}\nWrite the spec the way Jason Cohen would: the customer, the positioning, and what to cut. Then stop.`,
    },
    {
      id: "designer",
      name: "Julie Zhuo",
      role: "Designer",
      prompt: `${shared}\nOwn the screenshots and this one change. Do not add a second idea.`,
    },
    {
      id: "architect",
      name: "Martin Fowler",
      role: "Architect",
      prompt: `${shared}\nWrite a short architecture note.`,
    },
    {
      id: "frontend",
      name: "Boris Cherny",
      role: "Frontend",
      prompt: `${shared}\nBuild the local pages. Do not copy logos, colors, or image files.`,
    },
    {
      id: "backend",
      name: "Boris Cherny",
      role: "Backend",
      prompt: `${shared}\nBuild /health and a session cookie. Do not publish the site.`,
    },
    {
      id: "tester",
      name: "Kent Beck",
      role: "Tester",
      prompt: `${shared}\nCheck the pages and watch the run logs.`,
    },
    {
      id: "verifier",
      name: "Margaret Hamilton",
      role: "Verifier",
      prompt: `${shared}\nPass only with evidence and a clean log.`,
    },
  ];
}

const DESIGN: LineDesign = {
  title: "Say what “Submit” does",
  reason: "A vague label makes the customer guess the outcome.",
  detail:
    "On the home page, the action labeled “Submit” becomes “Create your account”. Nothing else on the page changes.",
  selectedId: null,
  options: [
    {
      id: "label",
      title: "Say what “Submit” does",
      rationale: "A vague label makes the customer guess the outcome.",
      detail:
        "On the home page, the action labeled “Submit” becomes “Create your account”. Nothing else on the page changes.",
      after: null,
    },
    {
      id: "primary",
      title: "Keep one primary action",
      rationale: "Two filled actions ask for a choice before the product is clear.",
      detail: "Submit stays the only filled action. The other actions become quiet text links.",
      after: null,
    },
    {
      id: "sentence",
      title: "State the outcome beside the action",
      rationale: "The page names the product and not what the customer has after they act.",
      detail: "Under Submit, add one sentence: “You can start as soon as the account exists.”",
      after: null,
    },
  ],
};

/** The browser preview walks the same stages. The desktop app drives the real site. */
export function previewStart(url: string): LineRun {
  return {
    id: "preview",
    url,
    stage: "login",
    status: "paused",
    checkpoint: "login",
    pause:
      "Finish sign-in in the browser, then continue. A captcha, email check, or second factor stays with you.",
    pages: [
      {
        name: "out-0",
        title: "Home",
        loggedIn: false,
        screenshot: frame("Home, signed out", "#F1F4EB"),
      },
    ],
    design: null,
    team: [],
    compares: [],
    report: null,
    error: null,
    bugUrl: null,
    localUrl: null,
  };
}

export function previewContinue(run: LineRun): LineRun {
  if (run.checkpoint === "login") {
    return {
      ...run,
      stage: "design",
      checkpoint: "design",
      pause: DESIGN.detail,
      design: DESIGN,
      team: team(run.url, DESIGN.detail),
      pages: [
        ...run.pages,
        {
          name: "in-1",
          title: "Account",
          loggedIn: true,
          screenshot: frame("Account, signed in", "#FAFDF7"),
        },
      ],
    };
  }
  if (run.checkpoint === "design" || run.checkpoint === "verify") {
    return {
      ...run,
      stage: "done",
      status: "passed",
      checkpoint: null,
      pause: null,
      report: "The local pages include the captured headings and the one change.",
      compares: [
        {
          name: "home",
          original: frame("Original", "#F1F4EB"),
          clone: frame("Local clone", "#FAFDF7"),
          delta: null,
        },
      ],
    };
  }
  return run;
}

export function previewRedirect(run: LineRun, text: string): LineRun {
  if (!run.design) return { ...run, pause: text };
  const design = { ...run.design, detail: text };
  return { ...run, design, pause: text, team: team(run.url, text) };
}

export function previewSavePrompt(run: LineRun, roleId: string, prompt: string): LineRun {
  return {
    ...run,
    team: run.team.map((role) => (role.id === roleId ? { ...role, prompt } : role)),
  };
}
