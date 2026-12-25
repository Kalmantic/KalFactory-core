/** Direct re-exports. The worker lives in the desktop package, so no CJS unwrap. */
export { classifyBlock } from "../clone/block.js";
export { chooseDesignChange } from "../clone/design.js";
export { humanReasonFrom, looksLoggedIn } from "../clone/human.js";
export { CHROME_USER_AGENT } from "../clone/identity.js";
export { pixelDelta } from "../clone/pixels.js";
export { probeSite } from "../clone/probe.js";
export { buildProject, setupProject } from "../clone/project.js";
export { serveCloneProject } from "../clone/serve.js";
export { teamFor } from "../clone/team.js";
export { verifyClone } from "../clone/verify.js";
export { groupBugs } from "../studio/bugs.js";
export { setLogVersion } from "../studio/logs.js";
export { askModel } from "../studio/model.js";
export { DEFAULT_PERSONAS, ensureTeam, personaFor } from "../studio/personas.js";
export { markMember, saveArtifact, startTeamRun } from "../studio/team-run.js";
