const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  createIsolatedDesktopEnv,
  isTransientFactoryDiscoveryWait,
  startFactoryAfterProviderDiscovery,
} = require("./packaged-app-smoke.js");

test("packaged smoke explicitly suppresses OS protocol registration", () => {
  const env = createIsolatedDesktopEnv({
    home: "/isolated/daemon",
    listen: "127.0.0.1:12345",
    userData: "/isolated/electron",
    cdpPort: 12346,
    factoryParent: "/isolated/factories",
  });
  assert.equal(env.OPENKALS_DESKTOP_SMOKE, "1");
  assert.equal(env.OPENKALS_SMOKE_SKIP_OS_PROTOCOL, "1");
  assert.equal(env.OPENKALS_HOME, "/isolated/daemon");
  assert.equal(env.OPENKALS_ELECTRON_USER_DATA_DIR, "/isolated/electron");
});

test("packaged smoke retries only the empty pre-start provider discovery wait", async () => {
  const transient = {
    ok: false,
    code: "waiting_for_provider",
    message: "Provider discovery is still in progress.",
    snapshot: null,
    factoryIds: [],
    resume: "none",
  };
  const started = {
    ok: true,
    code: null,
    message: null,
    snapshot: { factoryId: "factory_smoke", revision: 1 },
    factoryIds: ["factory_smoke"],
    resume: "exact",
  };
  const results = [transient, started];
  let attempts = 0;

  const result = await startFactoryAfterProviderDiscovery({
    start: async () => {
      attempts += 1;
      return results.shift();
    },
    deadline: 10,
    now: () => attempts,
    wait: async () => {},
  });

  assert.equal(attempts, 2);
  assert.equal(result, started);
  assert.equal(isTransientFactoryDiscoveryWait(transient), true);
});

test("packaged smoke keeps real Factory provider stalls terminal", async () => {
  const stalled = {
    ok: false,
    code: "waiting_for_provider",
    message: "Provider discovery is still in progress.",
    snapshot: { factoryId: "factory_smoke", status: "waiting_for_provider" },
    factoryIds: ["factory_smoke"],
    resume: "exact",
  };
  let attempts = 0;

  const result = await startFactoryAfterProviderDiscovery({
    start: async () => {
      attempts += 1;
      return stalled;
    },
    deadline: 10,
    now: () => attempts,
    wait: async () => {},
  });

  assert.equal(attempts, 1);
  assert.equal(result, stalled);
  assert.equal(isTransientFactoryDiscoveryWait(stalled), false);
});

test("packaged smoke does not retry near-miss discovery responses", async () => {
  const base = {
    ok: false,
    code: "waiting_for_provider",
    message: "Provider discovery is still in progress.",
    snapshot: null,
    factoryIds: [],
    resume: "none",
  };

  for (const response of [
    { ...base, resume: "new_linked" },
    { ...base, message: "Provider discovery is unavailable." },
  ]) {
    let attempts = 0;
    const result = await startFactoryAfterProviderDiscovery({
      start: async () => {
        attempts += 1;
        return response;
      },
      deadline: 10,
      now: () => attempts,
      wait: async () => {},
    });

    assert.equal(attempts, 1);
    assert.equal(result, response);
    assert.equal(isTransientFactoryDiscoveryWait(response), false);
  }
});

test("packaged smoke stops a perpetual discovery wait at the deadline", async () => {
  const transient = {
    ok: false,
    code: "waiting_for_provider",
    message: "Provider discovery is still in progress.",
    snapshot: null,
    factoryIds: [],
    resume: "none",
  };
  let attempts = 0;
  let clock = 0;

  const result = await startFactoryAfterProviderDiscovery({
    start: async () => {
      attempts += 1;
      return transient;
    },
    deadline: 2500,
    now: () => clock,
    wait: async (milliseconds) => {
      clock += milliseconds;
    },
  });

  assert.equal(clock, 2500);
  assert.equal(attempts, 3);
  assert.equal(result, transient);
});
