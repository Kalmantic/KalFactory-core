const app = document.getElementById("app");
const themeBtn = document.getElementById("theme");
const state = { token: localStorage.getItem("cf-token"), copy: null, run: null, status: null };
const badgeEl = document.getElementById("badge");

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

function escapeHtml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function copy() {
  return state.copy;
}

function inputScreen(error) {
  const c = copy();
  app.innerHTML = `
    <h1>${escapeHtml(c.inputTitle)}</h1>
    <p class="lead">${escapeHtml(c.inputLead)}</p>
    <form id="intake">
      <label for="url">${escapeHtml(c.urlLabel)}</label>
      <input id="url" name="url" placeholder="https://" />
      <label for="note">${escapeHtml(c.noteLabel)}</label>
      <textarea id="note" name="note" placeholder="${escapeHtml(c.notePlaceholder)}"></textarea>
      <label for="companySite">${escapeHtml(c.companyLabel)}</label>
      <input id="companySite" name="companySite" placeholder="yourcompany.com" />
      <label for="email">${escapeHtml(c.emailLabel)}</label>
      <input id="email" name="email" placeholder="you@yourcompany.com" />
      ${error ? `<p class="error" id="error">${escapeHtml(error)}</p>` : ""}
      <button class="primary" type="submit">${escapeHtml(c.start)}</button>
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
  app.innerHTML = `<h1>${escapeHtml(copy().limitTitle)}</h1><p class="lead">${escapeHtml(message)}</p>`;
}

function busyScreen() {
  const c = copy();
  app.innerHTML = `<h1>${escapeHtml(c.busyTitle)}</h1><p class="lead">${escapeHtml(c.busyBody)}</p>`;
}

function showBadge(run) {
  const text = (run && run.badge) || (state.status && state.status.badge) || copy().badgeFallback;
  badgeEl.textContent = text;
}

function memberCard(member) {
  let stateClass = "";
  if (member.active) stateClass = "active";
  else if (member.done) stateClass = "done";
  return `<article class="card ${stateClass}">
    <div class="row"><span class="mono">${monogram(member.persona)}</span>
    <div><strong>${escapeHtml(member.role)}</strong> · ${escapeHtml(member.persona)}
    <div class="muted">${escapeHtml(member.note)}</div>
    ${member.artifact ? `<details><summary>Open what they wrote</summary><pre>${escapeHtml(member.artifact)}</pre></details>` : ""}
    </div></div></article>`;
}

function progressLine(members) {
  const done = members.filter((member) => member.done).length;
  const width = members.length ? Math.round((done / members.length) * 100) : 0;
  return `<div class="progress" aria-hidden="true"><span style="width:${width}%"></span></div>`;
}

const CAPTURE_WIDTH = 1280;
const CAPTURE_HEIGHT = 900;

function fitPreviews() {
  for (const frame of document.querySelectorAll("iframe.preview")) {
    const slot = frame.parentElement;
    if (!slot || slot.clientWidth === 0) continue;
    const scale = slot.clientWidth / CAPTURE_WIDTH;
    frame.style.width = `${CAPTURE_WIDTH}px`;
    frame.style.height = `${CAPTURE_HEIGHT}px`;
    frame.style.transform = `scale(${scale})`;
    frame.style.transformOrigin = "top left";
    slot.style.height = `${Math.round(CAPTURE_HEIGHT * scale)}px`;
  }
}

function pickedPages(run) {
  if (!run.pages.length) return "";
  const items = run.pages
    .map(
      (page) =>
        `<li><strong>${escapeHtml(page.title)}</strong><div class="muted">${escapeHtml(page.url)}</div></li>`,
    )
    .join("");
  return `<p class="muted" id="pages-picked">${escapeHtml(copy().pagesPicked)}</p><ul class="picked">${items}</ul>`;
}

function modelNote() {
  const message = state.status && state.status.modelMessage;
  if (!message) return "";
  return `<p class="note" id="model-note">${escapeHtml(copy().modelFallback)}</p>`;
}

function compareBlock(run) {
  const c = copy();
  const page = run.pages[0];
  if (!page) return `<p class="muted">${escapeHtml(c.previewEmpty)}</p>`;
  const original = page.thumbnail
    ? `<img alt="${escapeHtml(c.originalLabel)}" src="/api/run/${run.token}/shot/${page.name}" />`
    : `<p class="muted">${escapeHtml(c.previewEmpty)}</p>`;
  const clone = page.cloneShot
    ? `<img alt="${escapeHtml(c.cloneLabel)}" src="/api/run/${run.token}/clone/${page.name}" />`
    : `<div class="preview-slot"><iframe class="preview" title="${escapeHtml(c.cloneLabel)}" src="/run/${run.token}/preview"></iframe></div>`;
  const match = (run.matches || []).find((item) => item.name === page.name);
  const matchText =
    match && match.matchPercent !== null ? `Match check: ${match.matchPercent}%` : c.matchPending;
  return `${pickedPages(run)}<div class="compare">
    <figure><p class="muted">${escapeHtml(c.originalLabel)}</p>${original}</figure>
    <figure><p class="muted">${escapeHtml(c.cloneLabel)}</p>${clone}</figure>
  </div>
  <p class="match">${escapeHtml(matchText)}</p>`;
}

function buildScreen(run) {
  const c = copy();
  app.innerHTML = `<div class="split"><section>
    <h1>${escapeHtml(c.buildTitle)}</h1>
    <p class="lead">${escapeHtml(c.buildLead)}</p>
    ${modelNote()}
    ${progressLine(run.members)}
    ${run.error ? `<p class="error">${escapeHtml(run.error)}</p>` : ""}
    ${run.members.map((member) => memberCard(member)).join("")}
    </section><section>
    ${compareBlock(run)}
    </section></div>`;
}

function fillEstimate(template, estimate) {
  const values = {
    pages: String(estimate.built.length),
    personWeeks: `${estimate.personWeeksLow.toFixed(1)}–${estimate.personWeeksHigh.toFixed(1)}`,
    calendarWeeks: `${estimate.calendarWeeksLow}–${estimate.calendarWeeksHigh}`,
    factory: estimate.factoryLabel,
  };
  return template.replace(/\{(\w+)\}/g, (_, key) => values[key] ?? "");
}

function estimateScreen(run) {
  const e = run.estimate;
  const c = copy();
  const thumbs = e.built
    .map(
      (page) =>
        `<figure><img alt="${escapeHtml(page.title)}" src="/api/run/${run.token}/shot/${page.name}" /><figcaption>${escapeHtml(page.title)}</figcaption></figure>`,
    )
    .join("");
  const rows = e.breakdown
    .map(
      (item) =>
        `<tr><td>${escapeHtml(item.name)}</td><td>${item.lowWeeks.toFixed(2)}–${item.highWeeks.toFixed(2)}</td><td>${escapeHtml(item.reasoning)}</td></tr>`,
    )
    .join("");
  app.innerHTML = `
    <p class="estimate-label">${escapeHtml(c.estimateKicker)}</p>
    <h1>${escapeHtml(c.estimateTitle)}</h1>
    <p class="lead">${escapeHtml(e.disclaimer)}</p>
    <div class="stats">
      <article class="stat"><p class="muted">${escapeHtml(c.personWeeksLabel)}</p><strong>${e.personWeeksLow.toFixed(1)}–${e.personWeeksHigh.toFixed(1)}</strong><p>${escapeHtml(c.personWeeksUnit)}</p></article>
      <article class="stat"><p class="muted">${escapeHtml(c.calendarLabel)}</p><strong>${e.calendarWeeksLow}–${e.calendarWeeksHigh}</strong><p>${escapeHtml(c.calendarUnit)}</p><p class="note">${escapeHtml(e.calendarNote)}</p></article>
      <article class="stat"><p class="muted">${escapeHtml(c.factoryLabel)}</p><strong>${escapeHtml(e.factoryLabel)}</strong></article>
    </div>
    <h2>${escapeHtml(c.builtTitle)}</h2>
    <div class="thumbs">${thumbs}</div>
    ${compareBlock(run)}
    <details open>
      <summary>${escapeHtml(c.breakdownTitle)}</summary>
      <table>
        <thead><tr><th>${escapeHtml(c.breakdownPart)}</th><th>${escapeHtml(c.breakdownEffort)}</th><th>${escapeHtml(c.breakdownWhy)}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </details>
    <h2>${escapeHtml(c.unknownTitle)}</h2>
    <p>${escapeHtml(e.unknownsNote)}</p>
    <ul>${e.unknowns.map((item) => `<li><strong>${escapeHtml(item.name)}</strong> — ${escapeHtml(item.reason)}</li>`).join("")}</ul>
    <button class="primary" id="next">${escapeHtml(c.nextPlan)}</button>`;
  document.getElementById("next").addEventListener("click", async () => {
    await api("/api/plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: run.token }),
    });
    poll();
  });
}

function planScreen(run, plan) {
  const e = run.estimate;
  const parts = e.breakdown
    .map((item) => {
      const owner = plan.owners[item.owner] || plan.unknownOwner;
      return `<li><span>${escapeHtml(item.name)}</span><span class="chip">${escapeHtml(owner)}</span></li>`;
    })
    .join("");
  const unknowns = e.unknowns
    .map(
      (item) =>
        `<li><span>${escapeHtml(item.name)}</span><span class="chip">${escapeHtml(plan.unknownOwner)}</span></li>`,
    )
    .join("");
  app.innerHTML = `
    <h1>${escapeHtml(plan.title)}</h1>
    <p class="lead">${escapeHtml(plan.offer)}</p>
    <p>${escapeHtml(fillEstimate(plan.numbers, e))}</p>
    <h2>${escapeHtml(plan.buildTitle)}</h2>
    <p>${escapeHtml(plan.buildLead)}</p>
    <ol class="parts">${parts}${unknowns}</ol>
    <h2>${escapeHtml(plan.setupTitle)}</h2>
    <ul>${plan.setupItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
    <h2>${escapeHtml(plan.operateTitle)}</h2>
    <p>${escapeHtml(plan.operateLead)}</p>
    <div class="timeline">${plan.timeline.map((step) => `<article class="card"><strong>${escapeHtml(step.step)}. ${escapeHtml(step.title)}</strong><p>${escapeHtml(step.detail)}</p></article>`).join("")}</div>
    <button class="primary" id="cta">${escapeHtml(plan.cta)}</button>`;
  document.getElementById("cta").addEventListener("click", async () => {
    await api("/api/request", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: run.token }),
    });
    poll();
  });
}

function thanksScreen() {
  const c = copy();
  app.innerHTML = `<h1>${escapeHtml(c.thanksTitle)}</h1><p class="lead">${escapeHtml(c.thanksBody)}</p>`;
}

async function poll() {
  if (!state.copy) state.copy = await api("/api/copy");
  state.status = await api("/api/status");
  if (!state.token) {
    showBadge(null);
    inputScreen();
    return;
  }
  const run = await api(`/api/run/${state.token}`);
  showBadge(run);
  if (run.error && !run.estimate && run.status === "failed") {
    buildScreen(run);
    return;
  }
  state.run = run;
  if (run.screen === "thanks") thanksScreen();
  else if (run.screen === "busy" || run.status === "waiting") busyScreen();
  else if (run.screen === "plan") planScreen(run, state.copy.plan);
  else if (run.estimate) estimateScreen(run);
  else buildScreen(run);
  fitPreviews();
  if (run.status === "running" || run.status === "queued" || run.status === "waiting") {
    setTimeout(poll, 700);
  }
}

window.addEventListener("resize", fitPreviews);

if (new URLSearchParams(location.search).get("fresh") === "1") {
  localStorage.removeItem("cf-token");
  state.token = null;
}
poll();
