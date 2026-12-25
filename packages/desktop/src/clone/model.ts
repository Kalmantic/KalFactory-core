export const CLONE_STAGES = ["setup", "login", "capture", "design", "build", "verify"] as const;

export type CloneStage = (typeof CLONE_STAGES)[number] | "done";

export interface DesignOption {
  id: string;
  title: string;
  rationale: string;
  detail: string;
  /** Painted preview of this change. Missing on runs saved before the picture existed. */
  after?: string | null;
}

export interface DesignChange {
  title: string;
  reason: string;
  detail: string;
  options: DesignOption[];
  selectedId: string | null;
}

export interface TeamRole {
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

export interface CapturedPage {
  name: string;
  url: string;
  title: string;
  headings: string[];
  buttons: string[];
  loggedIn: boolean;
  screenshot: string | null;
  text?: string;
}

export interface CloneCompare {
  name: string;
  original: string;
  clone: string;
  delta: number | null;
}

export interface CloneRun {
  id: string;
  url: string;
  stage: CloneStage;
  status: "running" | "paused" | "passed" | "failed";
  checkpoint: "login" | "design" | "verify" | "blocked" | null;
  pause: string | null;
  pages: CapturedPage[];
  design: DesignChange | null;
  team: TeamRole[];
  projectPath: string;
  attempt: number;
  repair: string | null;
  report: string | null;
  bugUrl: string | null;
  compares: CloneCompare[];
  error: string | null;
  localUrl: string | null;
}

export interface ObservedPage {
  url: string;
  title: string;
  headings: string[];
  buttons: string[];
  text: string;
  loggedIn: boolean;
  hasPassword: boolean;
  humanReason: string | null;
  status: number | null;
  screenshot: Buffer | null;
}

export interface SignupIdentity {
  email: string;
  password: string;
}

export interface SiteBrowser {
  open(url: string): Promise<ObservedPage>;
  captureLinked(from: ObservedPage): Promise<ObservedPage[]>;
  trySignup(identity: SignupIdentity): Promise<ObservedPage>;
  screenshot(url: string): Promise<Buffer | null>;
  close(): Promise<void>;
}

export interface BrowserLaunch {
  userDataDir: string;
  headless: boolean;
}
