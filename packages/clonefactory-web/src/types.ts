export type Screen = "input" | "build" | "estimate" | "plan" | "thanks" | "limit" | "busy";

export type JobStatus = "waiting" | "queued" | "running" | "passed" | "failed";

export interface MemberState {
  id: string;
  role: string;
  persona: string;
  principle: string;
  doing: string;
  note: string;
  artifact: string;
  active: boolean;
  done: boolean;
}

export interface PreviewPage {
  name: string;
  title: string;
  url: string;
  thumbnail: string | null;
  cloneShot: string | null;
}

export interface EffortItem {
  name: string;
  kind: "page" | "feature";
  lowWeeks: number;
  highWeeks: number;
  reasoning: string;
  owner: string;
}

export interface UnknownItem {
  name: string;
  reason: string;
}

export interface MatchCheck {
  name: string;
  label: string;
  delta: number | null;
  matchPercent: number | null;
}

export interface Estimate {
  label: "Estimate";
  disclaimer: string;
  built: PreviewPage[];
  features: string[];
  personWeeksLow: number;
  personWeeksHigh: number;
  calendarWeeksLow: number;
  calendarWeeksHigh: number;
  calendarNote: string;
  teamSize: string;
  factoryMs: number;
  factoryLabel: string;
  breakdown: EffortItem[];
  unknowns: UnknownItem[];
  unknownsNote: string;
}

export interface WorkerHardware {
  platform: string;
  localTest: boolean;
  machine: string;
  chip: string;
  badge: string;
}

export interface RunRecord {
  id: string;
  token: string;
  url: string;
  note: string;
  companySite: string;
  email: string;
  domain: string;
  screen: Screen;
  status: JobStatus;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
  members: MemberState[];
  pages: PreviewPage[];
  previewHtml: string;
  previewUrl: string | null;
  matches: MatchCheck[];
  estimate: Estimate | null;
  requestSaved: boolean;
  provider: string;
  badge: string | null;
  workerMachine: string | null;
  localTest: boolean;
}
