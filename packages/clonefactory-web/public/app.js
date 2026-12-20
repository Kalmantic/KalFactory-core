const app = document.getElementById("app");
const themeBtn = document.getElementById("theme");
const state = { token: localStorage.getItem("cf-token"), copy: null, run: null, screen: "input" };

function theme() {
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

function setTheme(next) {
  document.documentElement.setAttribute("data-theme", next);
  themeBtn.textContent = next === "dark" ? "Light" : "Dark";
}

setTheme(new URLSearchParams(location.search).get("theme") || "light");
themeBtn.addEventListener("click", () => setTheme(theme() === "dark" ? "light" : "dark"));

function monogram(name) {
  return name
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2);
}

async function api(path, options) {
  const response = await fetch(path, options);
  return response.json();
}

function inputScreen(error) {
  app.innerHTML = `
    <h1>What should we clone?</h1>
    <p class="lead">Paste a public page. We will clone what we can see, then estimate the work.</p>
    <form id="intake">
      <label for="url">Public page</label>
      <input id="url" name="url" placeholder="https://" />
      <label for="note">Optional note</label>
      <textarea id="note" name="note" placeholder="their onboarding flow"></textarea>
      <label for="companySite">Your company site</label>
      <input id="companySite" name="companySite" placeholder="yourcompany.com" />
      <label for="email">Work email</label>
      <input id="email" name="email" placeholder="you@yourcompany.com" />
      ${error ? `<p class="error" id="error">${error}</p>` : ""}
      <button class="primary" type="submit">Start the clone</button>
    </form>`;
  document.getElementById("intake").addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      url: document.getElementById("url").value,
      note: document.getElementById("note").value,
      companySite: document.getElementById("companySite").value,
      email: document.getElementById("email").value,
    };
    const checked = await api("/api/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!checked.ok) {
      inputScreen(checked.message);
      restore(payload);
      return;
    }
    const started = await api("/api/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!started.ok) {
      if (started.screen === "limit") limitScreen(started.message);
      else inputScreen(started.message);
      return;
    }
    state.token = started.token;
    localStorage.setItem("cf-token", started.token);
    poll();
  });
}

function restore(payload) {
  for (const key of Object.keys(payload)) {
    const field = document.getElementById(key);
    if (field) field.value = payload[key];
  }
}

function limitScreen(message) {
  app.innerHTML = `<h1>The factory is paused</h1><p class="lead">${message}</p>`;
}

function memberCard(member) {
  return `<article class="card ${member.active ? "active" : ""}">
    <div class="row"><span class="mono">${monogram(member.persona)}</span>
    <div><strong>${member.role}</strong> · ${member.persona}<div class="muted">${member.note}</div>
    ${member.artifact ? `<details><summary>Open what they wrote</summary><pre>${escapeHtml(member.artifact)}</pre></details>` : ""}
    </div></div></article>`;
}

function escapeHtml(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function buildScreen(run) {
  const thumbs = run.pages
    .map(
      (page) =>
        `<img alt="${escapeHtml(page.title)}" src="/api/run/${run.token}/shot/${page.name}" />`,
    )
    .join("");
  app.innerHTML = `<div class="split"><section>
    <h1>The team is working</h1>
    <p class="lead">Watch each person take a turn. There is nothing for you to do yet.</p>
    ${run.error ? `<p class="error">${escapeHtml(run.error)}</p>` : ""}
    ${run.members.map((member) => memberCard(member)).join("")}
    </section><section>
    <p class="muted">Clone preview</p>
    <div class="thumbs">${thumbs}</div>
    <iframe class="preview" title="Clone preview" src="/run/${run.token}/preview"></iframe>
    </section></div>`;
}

function breakdown(estimate) {
  return estimate.breakdown
    .map(
      (item) =>
        `<details open><summary>${escapeHtml(item.name)} · ${item.lowWeeks.toFixed(2)}–${item.highWeeks.toFixed(2)} person-weeks</summary><p>${escapeHtml(item.reasoning)}</p></details>`,
    )
    .join("");
}

function estimateScreen(run) {
  const e = run.estimate;
  const thumbs = e.built
    .map(
      (page) =>
        `<figure><img alt="${escapeHtml(page.title)}" src="/api/run/${run.token}/shot/${page.name}" /><figcaption>${escapeHtml(page.title)}</figcaption></figure>`,
    )
    .join("");
  app.innerHTML = `
    <p class="estimate-label">Estimate</p>
    <h1>Estimate</h1>
    <p class="lead">${escapeHtml(e.disclaimer)}</p>
    <h2>What was built</h2>
    <div class="thumbs">${thumbs}</div>
    <h2>A normal team</h2>
    <p>${e.personWeeksLow.toFixed(1)}–${e.personWeeksHigh.toFixed(1)} person-weeks</p>
    ${breakdown(e)}
    <p>${e.calendarWeeksLow}–${e.calendarWeeksHigh} calendar weeks for ${escapeHtml(e.teamSize)}</p>
    ${breakdown(e)}
    <h2>This factory run</h2>
    <p>${escapeHtml(e.factoryLabel)}</p>
    ${breakdown(e)}
    <h2>Unknown</h2>
    <p>${escapeHtml(e.unknownsNote)}</p>
    <ul>${e.unknowns.map((item) => `<li><strong>${escapeHtml(item.name)}</strong> — ${escapeHtml(item.reason)}</li>`).join("")}</ul>
    <button class="primary" id="next">See how we'd do this for real</button>`;
  document.getElementById("next").addEventListener("click", async () => {
    await api("/api/plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: run.token }),
    });
    poll();
  });
}

/** Fill copy placeholders from this run's estimate. No new numbers are invented. */
function fillEstimate(template, estimate) {
  const values = {
    pages: String(estimate.built.length),
    pageNames: estimate.built.map((page) => page.title || page.name).join(", "),
    featureNames: estimate.features.join(", "),
    personWeeks: `${estimate.personWeeksLow.toFixed(1)}–${estimate.personWeeksHigh.toFixed(1)}`,
    calendarWeeks: `${estimate.calendarWeeksLow}–${estimate.calendarWeeksHigh}`,
    teamSize: estimate.teamSize,
    factory: estimate.factoryLabel,
  };
  return template.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? "");
}

function planScreen(run, copy) {
  const e = run.estimate;
  const numbers = fillEstimate(copy.numbers, e);
  const items = e.breakdown
    .map((item) => {
      const owner = copy.owners[item.owner] || copy.unknownOwner;
      return `<details open><summary>${escapeHtml(item.name)}</summary><p>${item.lowWeeks.toFixed(2)}–${item.highWeeks.toFixed(2)} person-weeks. ${escapeHtml(item.reasoning)}</p><p>${escapeHtml(owner)}</p></details>`;
    })
    .join("");
  const unknowns = e.unknowns
    .map(
      (item) =>
        `<details open><summary>${escapeHtml(item.name)}</summary><p>${escapeHtml(copy.unknownOwner)}. ${escapeHtml(item.reason)}</p></details>`,
    )
    .join("");
  const stages = copy.stages.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  const roles = copy.roles.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  app.innerHTML = `
    <h1>${escapeHtml(copy.title)}</h1>
    <p class="lead">${escapeHtml(copy.offer)}</p>
    <h2>${escapeHtml(copy.buildTitle)}</h2>
    <p>${escapeHtml(copy.buildLead)}</p>
    <p>${escapeHtml(numbers)}</p>
    <p>${escapeHtml(copy.stagesLead)}</p>
    <ol>${stages}</ol>
    <p>${escapeHtml(copy.orderLead)}</p>
    ${items}${unknowns}
    <h2>${escapeHtml(copy.setupTitle)}</h2>
    <p>${escapeHtml(copy.setupLead)}</p>
    <p>${escapeHtml(fillEstimate(copy.setupNumbers, e))}</p>
    <p>${escapeHtml(copy.rolesLead)}</p>
    <ul>${roles}</ul>
    <ul>${copy.setupItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
    <h2>${escapeHtml(copy.operateTitle)}</h2>
    <p>${escapeHtml(copy.operateLead)}</p>
    <p>${escapeHtml(copy.operateBody)}</p>
    <p>${escapeHtml(fillEstimate(copy.operateNumbers, e))}</p>
    <div class="timeline">${copy.timeline.map((step) => `<details open><summary>${escapeHtml(step.step)}. ${escapeHtml(step.title)}</summary><p>${escapeHtml(step.detail)}</p></details>`).join("")}</div>
    <button class="primary" id="cta">${escapeHtml(copy.cta)}</button>`;
  document.getElementById("cta").addEventListener("click", async () => {
    await api("/api/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: run.token }),
    });
    poll();
  });
}

function thanksScreen(copy) {
  app.innerHTML = `<h1>${escapeHtml(copy.thanksTitle)}</h1><p class="lead">${escapeHtml(copy.thanksBody)}</p>`;
}

async function poll() {
  if (!state.token) {
    inputScreen();
    return;
  }
  const run = await api(`/api/run/${state.token}`);
  if (run.error && !run.estimate && run.status === "failed") {
    buildScreen(run);
    return;
  }
  state.run = run;
  if (!state.copy) state.copy = await api("/api/copy");
  if (run.screen === "thanks" || run.requestSaved) thanksScreen(state.copy);
  else if (run.screen === "plan") planScreen(run, state.copy);
  else if (run.estimate) estimateScreen(run);
  else buildScreen(run);
  if (run.status === "running") setTimeout(poll, 700);
}

if (new URLSearchParams(location.search).get("fresh") === "1") {
  localStorage.removeItem("cf-token");
  state.token = null;
}
poll();
