import { describe, expect, it } from "vitest";

import { NO_MODEL_MESSAGE } from "./model.js";

describe("NO_MODEL_MESSAGE", () => {
  it("stays calm and says the clone still builds", () => {
    expect(NO_MODEL_MESSAGE).toBe(
      "Antigravity is not signed in, and no model is reachable. The team will use plain notes and still build the clone.",
    );
  });
});
