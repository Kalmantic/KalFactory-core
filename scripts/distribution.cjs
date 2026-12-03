"use strict";

const DISTRIBUTION_ENV = "OPENKALS_DISTRIBUTION";

const DISTRIBUTIONS = Object.freeze({
  official: Object.freeze({
    id: "official",
    productName: "Software Factory",
    windowTitle: "Software Factory by Open Factory AI",
    artifactName: "Software-Factory",
    officialAccount: false,
    officialUpdater: false,
    officialOAuthProtocol: false,
  }),
  "self-hosted": Object.freeze({
    id: "self-hosted",
    productName: "Software Factory",
    windowTitle: "Software Factory by Open Factory AI",
    artifactName: "Software-Factory",
    officialAccount: false,
    officialUpdater: false,
    officialOAuthProtocol: false,
  }),
});

function resolveDistribution(environment = process.env) {
  const raw = environment[DISTRIBUTION_ENV];
  if (raw === undefined || raw === null || raw.trim() === "") {
    return DISTRIBUTIONS["self-hosted"];
  }
  const profile = DISTRIBUTIONS[raw];
  if (!profile) {
    throw new Error(
      `${DISTRIBUTION_ENV} must be exactly "official" or "self-hosted"; received ${JSON.stringify(raw)}`,
    );
  }
  return profile;
}

function assertOfficialDistribution(environment = process.env, action = "Official release action") {
  const distribution = resolveDistribution(environment);
  if (distribution.id !== "official") {
    throw new Error(`${action} requires ${DISTRIBUTION_ENV}=official`);
  }
  return distribution;
}

module.exports = {
  DISTRIBUTION_ENV,
  DISTRIBUTIONS,
  assertOfficialDistribution,
  resolveDistribution,
};
