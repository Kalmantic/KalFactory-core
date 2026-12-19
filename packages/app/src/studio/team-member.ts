export interface Persona {
  id: string;
  role: string;
  persona: string;
  principle: string;
  model: string;
  prompt: string;
}

export interface TeamCard {
  id: string;
  role: string;
  persona?: string;
  name?: string;
  principle?: string;
  prompt?: string;
  doing?: string;
  artifact?: string;
  active?: boolean;
}

/** Pipeline order. Settings and the studio both render this list. */
export const FALLBACK_TEAM: TeamCard[] = [
  {
    id: "researcher",
    role: "Researcher",
    persona: "April Dunford",
    principle: "Name the alternatives, the unique value, and the market category.",
  },
  {
    id: "interviewer",
    role: "Interviewer",
    persona: "Rob Fitzpatrick",
    principle: "Ask about past behavior. Do not pitch, and do not ask for compliments.",
  },
  {
    id: "pm",
    role: "PM",
    persona: "Jason Cohen",
    principle: "Name the customer pain and cut what they would not pay for.",
  },
  {
    id: "designer",
    role: "Designer",
    persona: "Julie Zhuo",
    principle: "Ask what the user is trying to do, then leave one next action.",
  },
  {
    id: "architect",
    role: "Architect",
    persona: "Martin Fowler",
    principle: "Keep the data model simple and the boundaries clear enough to change.",
  },
  {
    id: "frontend",
    role: "Frontend",
    persona: "Boris Cherny",
    principle: "Plan the UI, change it in small steps, and check the page.",
  },
  {
    id: "backend",
    role: "Backend",
    persona: "Boris Cherny",
    principle: "Plan the data and APIs, then check the running result.",
  },
  {
    id: "tester",
    role: "Tester",
    persona: "Kent Beck",
    principle: "Write a small test for the behavior, then make it pass.",
  },
  {
    id: "verifier",
    role: "Verifier",
    persona: "Margaret Hamilton",
    principle: "Assume a failure mode and require evidence before done.",
  },
];

export function who(member: TeamCard): string {
  const named = member.persona || member.name;
  const fallback = FALLBACK_TEAM.find((item) => item.id === member.id);
  if (!named || named === member.role) return fallback?.persona || member.role;
  return named;
}

export function lineOf(member: TeamCard): string {
  if (member.doing) return member.doing;
  if (member.principle) return member.principle;
  return FALLBACK_TEAM.find((item) => item.id === member.id)?.principle || "";
}

export function initials(name: string): string {
  return name
    .split(" ")
    .map((part) => part[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function asPersona(item: unknown): Persona | null {
  if (!item || typeof item !== "object") return null;
  if (!("id" in item) || typeof item.id !== "string") return null;
  if (!("role" in item) || typeof item.role !== "string") return null;
  if (!("persona" in item) || typeof item.persona !== "string") return null;
  if (!("principle" in item) || typeof item.principle !== "string") return null;
  if (!("model" in item) || typeof item.model !== "string") return null;
  if (!("prompt" in item) || typeof item.prompt !== "string") return null;
  return {
    id: item.id,
    role: item.role,
    persona: item.persona,
    principle: item.principle,
    model: item.model,
    prompt: item.prompt,
  };
}

/** Boundary parse for studio_team. A bad payload yields an empty list. */
export function readTeam(value: unknown): Persona[] {
  if (!value || typeof value !== "object" || !("team" in value) || !Array.isArray(value.team)) {
    return [];
  }
  return value.team.flatMap((item) => {
    const persona = asPersona(item);
    return persona ? [persona] : [];
  });
}

export function readSavedPersona(value: unknown): Persona | null {
  if (!value || typeof value !== "object" || !("persona" in value)) return null;
  return asPersona(value.persona);
}
