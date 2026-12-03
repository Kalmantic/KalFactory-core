// Local deterministic transport fixture. It never launches a real agent binary or calls a model.
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const crypto = require("node:crypto");
const root = process.env.RESTART_FIXTURE_ROOT;
if (!root || !fs.existsSync(path.join(root, "fixture-owned")))
  throw Error("Missing isolated fixture ownership marker");
const record = (entry) =>
  fs.appendFileSync(
    path.join(root, "turns.jsonl"),
    JSON.stringify({ ...entry, pid: process.pid, at: new Date().toISOString() }) + "\n",
  );
function maker(cwd, station) {
  if (!fs.realpathSync(cwd).startsWith(fs.realpathSync(root) + path.sep))
    throw Error("Workspace outside isolated fixture");
  for (const folder of ["public", "tests", "openwiki", "built-by"])
    fs.mkdirSync(path.join(cwd, folder), { recursive: true });
  fs.writeFileSync(path.join(cwd, "built-by", station + ".txt"), station + "\n");
  fs.writeFileSync(
    path.join(cwd, "public/index.html"),
    `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Focus list</title>
  <style>
    :root { color-scheme: dark; font-family: Georgia, serif; background: #11130f; color: #f6f1df; }
    body { margin: 0; min-height: 100vh; background: linear-gradient(145deg, #11130f, #24352c); }
    header { padding: 48px 32px 20px; max-width: 760px; margin: auto; }
    main { padding: 24px 32px 64px; max-width: 760px; margin: auto; display: grid; gap: 20px; }
    label, input, button { font: inherit; }
    input { padding: 12px; border-radius: 8px; border: 1px solid #86b89d; background: #f6f1df; color: #11130f; }
    button { padding: 12px 18px; border: 0; border-radius: 8px; background: #8fe3bf; color: #11130f; }
  </style>
</head>
<body>
  <header>
    <svg width="640" height="180" viewBox="0 0 640 180" role="img" aria-label="Layered cards becoming a focused plan">
      <rect width="640" height="180" rx="28" fill="#294b3b"/>
      <circle cx="520" cy="90" r="58" fill="#8fe3bf"/>
    </svg>
    <h1>Focus list</h1>
  </header>
  <main>
    <label for="task">Next task</label>
    <input id="task" placeholder="Write the next concrete step">
    <button id="save" type="button">Add to plan</button>
    <p id="result" data-testid="result" aria-live="polite">No task saved yet.</p>
  </main>
  <script>
    document.querySelector('#save').addEventListener('click', () => {
      const value = document.querySelector('#task').value.trim();
      localStorage.setItem('focus-task', value);
      document.querySelector('#result').textContent = value || 'Add a task first.';
    });
  </script>
</body>
</html>`,
  );
  fs.writeFileSync(
    path.join(cwd, "server.mjs"),
    `import http from 'node:http';import{readFile}from'node:fs/promises';const page=await readFile(new URL('./public/index.html',import.meta.url));const server=http.createServer((q,s)=>{s.writeHead(200,{'content-type':q.url==='/health'?'application/json':'text/html'});s.end(q.url==='/health'?'{}':page)});server.listen(Number(process.env.PORT||0),'127.0.0.1');process.on('SIGTERM',()=>server.close(()=>process.exit(0)));`,
  );
  fs.writeFileSync(
    path.join(cwd, "package.json"),
    JSON.stringify({
      name: "restart-fixture",
      private: true,
      type: "module",
      scripts: { start: "node server.mjs", test: "node --test" },
    }) + "\n",
  );
  fs.writeFileSync(
    path.join(cwd, "tests/app.test.js"),
    `import test from 'node:test';import assert from 'node:assert/strict';import{readFile}from'node:fs/promises';test('primary journey exists',async()=>assert.match(await readFile(new URL('../public/index.html',import.meta.url),'utf8'),/Add to plan/));`,
  );
  fs.writeFileSync(
    path.join(cwd, "README.md"),
    "# Focus list\n\nRun npm start. Add a task using the primary form.\n",
  );
  for (const page of ["overview", "design", "test-cases", "tech"])
    fs.writeFileSync(
      path.join(cwd, "openwiki", page + ".md"),
      "# " +
        page +
        "\n\nFocus list uses a local Node HTTP server. The wide and compact form retains one task in local storage.\n",
    );
}
function checker(prompt) {
  if (/Never request host verification again/.test(prompt))
    return { verdict: "accept", blocking: [] };
  return {
    verdict: "needs_host_verification",
    blocking: [
      {
        id: "visual_inspection_unavailable",
        issue: "A host-controlled receipt for this captured artifact is still required.",
      },
    ],
    hostVerificationRequest: {
      schemaVersion: 1,
      kind: "host_browser_request",
      scenarios: [
        {
          id: "add_task_wide",
          outcomeId: "working_app",
          title: "Add a task",
          viewport: "wide",
          steps: [
            {
              action: "fill",
              target: { by: "role", role: "textbox", name: "Next task" },
              value: "Review the plan",
            },
            { action: "click", target: { by: "role", role: "button", name: "Add to plan" } },
            {
              action: "expect_text",
              target: { by: "test_id", value: "result" },
              contains: "Review the plan",
            },
          ],
        },
        {
          id: "empty_task_compact",
          outcomeId: "working_app",
          title: "Empty task feedback",
          viewport: "compact",
          steps: [
            { action: "click", target: { by: "role", role: "button", name: "Add to plan" } },
            {
              action: "expect_text",
              target: { by: "test_id", value: "result" },
              contains: "Add a task first.",
            },
          ],
        },
      ],
    },
  };
}
if (process.argv.includes("--acp")) {
  const sessions = new Map();
  const send = (message) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  readline.createInterface({ input: process.stdin }).on("line", async (line) => {
    const request = JSON.parse(line),
      { method, params = {}, id } = request;
    let result = {};
    if (method === "initialize")
      result = {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: {}, sessionCapabilities: {} },
        agentInfo: { name: "Zero-model restart fixture", version: "1.0.0" },
        authMethods: [],
      };
    else if (method === "session/new" || method === "session/load") {
      const sessionId = params.sessionId || crypto.randomUUID();
      sessions.set(sessionId, params.cwd);
      result = {
        sessionId,
        modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Fixture" }] },
        models: {
          currentModelId: "fixture-cheap",
          availableModels: [{ modelId: "fixture-cheap", name: "Local zero-model fixture" }],
        },
      };
      send({
        method: "session/update",
        params: {
          sessionId,
          update: { sessionUpdate: "available_commands_update", availableCommands: [] },
        },
      });
    } else if (method === "session/prompt") {
      const prompt = params.prompt
        .filter((x) => x.type === "text")
        .map((x) => x.text)
        .join("\n");
      const answer = JSON.stringify(checker(prompt));
      record({
        station: "checker",
        model: "cursor/fixture-cheap",
        sessionId: params.sessionId,
        prompt,
      });
      send({
        method: "session/update",
        params: {
          sessionId: params.sessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } },
        },
      });
      result = { stopReason: "end_turn" };
    }
    if (id !== undefined) send({ id, result });
  });
} else {
  const promptArg = process.argv.find((x) => x.startsWith("--print="));
  if (!promptArg) {
    process.stdout.write(
      process.argv.includes("--version")
        ? "agy 1.0.0 fixture\n"
        : "fixture-cheap\tLocal zero-model fixture\n",
    );
    process.exit(0);
  }
  const prompt = promptArg.slice("--print=".length),
    cwd = process.cwd();
  const station = prompt.match(/FIXTURE_STATION:\s*(\w+)/)?.[1] || "unknown";
  if (station === "unknown") throw Error("Unrecognized station prompt");
  const conversationId = crypto.randomUUID();
  record({ station, model: "agy/fixture-cheap", conversationId, prompt });
  process.stdout.write(JSON.stringify({ event: "init", conversation_id: conversationId }) + "\n");
  if (station === "backend" && !fs.existsSync(path.join(root, "held-once"))) {
    fs.writeFileSync(path.join(root, "held-once"), String(process.pid));
    setInterval(() => {}, 1000);
  } else {
    maker(cwd, station);
    process.stdout.write(
      JSON.stringify({
        event: "result",
        result: { status: "SUCCESS", response: '{"ok":true}', conversation_id: conversationId },
      }) + "\n",
    );
  }
}
