import type { AdapterContext } from "./adapters.js";
import type { IntakeDraft, IntakeSourceConfig } from "./model.js";

const ENDPOINT = "https://api.linear.app/graphql";

interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  description: string;
  url: string;
}

export interface FiledLinearIssue {
  id: string;
  url: string;
  identifier: string;
}

async function linearQuery(
  token: string,
  query: string,
  variables: Record<string, string>,
): Promise<unknown> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { authorization: token, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`Linear returned ${response.status}`);
  const payload: unknown = await response.json();
  if (!payload || typeof payload !== "object")
    throw new Error("Linear returned an unreadable response.");
  if ("errors" in payload && Array.isArray(payload.errors) && payload.errors.length > 0) {
    const first = payload.errors[0];
    const message =
      first && typeof first === "object" && "message" in first && typeof first.message === "string"
        ? first.message
        : "Linear rejected the request.";
    throw new Error(message);
  }
  return "data" in payload ? payload.data : null;
}

function isIssue(value: unknown): value is LinearIssue {
  if (!value || typeof value !== "object") return false;
  if (!("id" in value) || typeof value.id !== "string") return false;
  if (!("identifier" in value) || typeof value.identifier !== "string") return false;
  if (!("title" in value) || typeof value.title !== "string") return false;
  if (!("url" in value) || typeof value.url !== "string") return false;
  return true;
}

function issueNodes(data: unknown): LinearIssue[] {
  if (!data || typeof data !== "object" || !("issues" in data)) return [];
  const issues = data.issues;
  if (
    !issues ||
    typeof issues !== "object" ||
    !("nodes" in issues) ||
    !Array.isArray(issues.nodes)
  ) {
    return [];
  }
  const nodes: LinearIssue[] = [];
  for (const node of issues.nodes) {
    if (!isIssue(node)) continue;
    const description =
      "description" in node && typeof node.description === "string" ? node.description : "";
    nodes.push({ ...node, description });
  }
  return nodes;
}

function teamFilter(team: string): string {
  return /^[0-9a-f-]{36}$/i.test(team) ? "id" : "key";
}

export async function pullLinear(
  source: IntakeSourceConfig,
  ctx: AdapterContext,
): Promise<IntakeDraft[]> {
  const token = await ctx.secrets.get(source.id);
  if (!token) throw new Error("Linear has no token saved on this Mac.");
  const team = (source.team ?? "").trim();
  const field = teamFilter(team);
  const data = await linearQuery(
    token,
    `query($team: String!) { issues(first: 20, filter: { team: { ${field}: { eq: $team } }, state: { type: { nin: ["completed", "canceled"] } } }) { nodes { id identifier title description url } } }`,
    { team },
  );
  const drafts: IntakeDraft[] = [];
  for (const issue of issueNodes(data)) {
    drafts.push({
      externalId: issue.id,
      kind: "bug",
      title: `${issue.identifier} ${issue.title}`,
      body: issue.description,
      url: issue.url,
      sourcePath: null,
    });
  }
  return drafts;
}

async function resolveTeamId(token: string, team: string): Promise<string> {
  if (teamFilter(team) === "id") return team;
  const data = await linearQuery(
    token,
    `query($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id } } }`,
    { key: team },
  );
  if (!data || typeof data !== "object" || !("teams" in data)) {
    throw new Error(`Linear has no team ${team}.`);
  }
  const teams = data.teams;
  if (!teams || typeof teams !== "object" || !("nodes" in teams) || !Array.isArray(teams.nodes)) {
    throw new Error(`Linear has no team ${team}.`);
  }
  const first = teams.nodes[0];
  if (!first || typeof first !== "object" || !("id" in first) || typeof first.id !== "string") {
    throw new Error(`Linear has no team ${team}.`);
  }
  return first.id;
}

export async function createLinearIssue(
  token: string,
  team: string,
  title: string,
  description: string,
): Promise<FiledLinearIssue> {
  const teamId = await resolveTeamId(token, team);
  const data = await linearQuery(
    token,
    `mutation($title: String!, $description: String!, $teamId: String!) { issueCreate(input: { title: $title, description: $description, teamId: $teamId }) { success issue { id url identifier } } }`,
    { title, description, teamId },
  );
  if (!data || typeof data !== "object" || !("issueCreate" in data)) {
    throw new Error("Linear did not create the issue.");
  }
  const created = data.issueCreate;
  if (!created || typeof created !== "object" || !("issue" in created) || !isIssue(created.issue)) {
    throw new Error("Linear did not create the issue.");
  }
  return { id: created.issue.id, url: created.issue.url, identifier: created.issue.identifier };
}

async function commentOnIssue(token: string, issueId: string, body: string): Promise<void> {
  await linearQuery(
    token,
    `mutation($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success } }`,
    { issueId, body },
  );
}

export async function linkLinearResult(
  itemId: string,
  source: IntakeSourceConfig,
  resultUrl: string,
  ctx: AdapterContext,
): Promise<void> {
  const token = await ctx.secrets.get(source.id);
  if (!token) throw new Error("Linear has no token saved on this Mac.");
  await commentOnIssue(token, itemId, `Factory result: ${resultUrl}`);
}
