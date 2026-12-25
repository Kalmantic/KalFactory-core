import type { RoleId } from "../studio/personas.js";
import { DEFAULT_PERSONAS } from "./desktop.js";
import type { MemberState } from "./types.js";

export const STAGE_NOTES: Record<RoleId, string> = {
  researcher: "Reading the public pages and naming what this product is.",
  interviewer: "Writing questions about real past use. Simulated notes stay labeled.",
  pm: "Cutting the work down to what a customer would actually use.",
  designer: "Laying out the screens and one clear next action.",
  architect: "Writing a simple plan and the effort for each page.",
  frontend: "Building the Next.js clone from the captured layout, styles, and images.",
  backend: "Starting the Next.js clone so the pages can be opened.",
  tester: "Checking the pages against the brief.",
  verifier: "Comparing the clone to the public pages before done.",
};

export function blankMembers(): MemberState[] {
  return DEFAULT_PERSONAS.map((persona) => ({
    id: persona.id,
    role: persona.role,
    persona: persona.persona,
    principle: persona.principle,
    doing: persona.principle,
    note: STAGE_NOTES[persona.id],
    artifact: "",
    active: false,
    done: false,
  }));
}

export function lightMember(members: MemberState[], id: RoleId, doing: string): MemberState[] {
  return members.map((member) => ({
    ...member,
    active: member.id === id,
    doing: member.id === id ? doing : member.doing,
  }));
}

export function finishMember(members: MemberState[], id: RoleId, artifact: string): MemberState[] {
  return members.map((member) =>
    member.id === id
      ? { ...member, artifact, active: false, done: true, doing: STAGE_NOTES[id] }
      : member,
  );
}
