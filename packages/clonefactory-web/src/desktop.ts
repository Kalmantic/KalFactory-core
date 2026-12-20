/**
 * Desktop sources compile as CommonJS. tsx wraps those named exports on default.
 * CloneFactory is ESM, so this file unwraps the modules it reuses.
 */
import * as blockNs from "../../desktop/src/clone/block.js";
import * as designNs from "../../desktop/src/clone/design.js";
import * as humanNs from "../../desktop/src/clone/human.js";
import * as identityNs from "../../desktop/src/clone/identity.js";
import * as probeNs from "../../desktop/src/clone/probe.js";
import * as projectNs from "../../desktop/src/clone/project.js";
import * as serveNs from "../../desktop/src/clone/serve.js";
import * as teamNs from "../../desktop/src/clone/team.js";
import * as verifyNs from "../../desktop/src/clone/verify.js";
import * as bugsNs from "../../desktop/src/studio/bugs.js";
import * as logsNs from "../../desktop/src/studio/logs.js";
import * as modelNs from "../../desktop/src/studio/model.js";
import * as personasNs from "../../desktop/src/studio/personas.js";
import * as teamRunNs from "../../desktop/src/studio/team-run.js";

function unwrap<T>(mod: T): T {
  if (mod && typeof mod === "object" && "default" in mod && mod.default) {
    return mod.default as T;
  }
  return mod;
}

const block = unwrap(blockNs);
const design = unwrap(designNs);
const human = unwrap(humanNs);
const identity = unwrap(identityNs);
const probe = unwrap(probeNs);
const project = unwrap(projectNs);
const serve = unwrap(serveNs);
const team = unwrap(teamNs);
const verify = unwrap(verifyNs);
const bugs = unwrap(bugsNs);
const logs = unwrap(logsNs);
const model = unwrap(modelNs);
const personas = unwrap(personasNs);
const teamRun = unwrap(teamRunNs);

export const classifyBlock = block.classifyBlock;
export const chooseDesignChange = design.chooseDesignChange;
export const humanReasonFrom = human.humanReasonFrom;
export const looksLoggedIn = human.looksLoggedIn;
export const CHROME_USER_AGENT = identity.CHROME_USER_AGENT;
export const probeSite = probe.probeSite;
export const buildProject = project.buildProject;
export const setupProject = project.setupProject;
export const serveCloneProject = serve.serveCloneProject;
export const teamFor = team.teamFor;
export const verifyClone = verify.verifyClone;
export const groupBugs = bugs.groupBugs;
export const setLogVersion = logs.setLogVersion;
export const askModel = model.askModel;
export const DEFAULT_PERSONAS = personas.DEFAULT_PERSONAS;
export const ensureTeam = personas.ensureTeam;
export const personaFor = personas.personaFor;
export const markMember = teamRun.markMember;
export const saveArtifact = teamRun.saveArtifact;
export const startTeamRun = teamRun.startTeamRun;
