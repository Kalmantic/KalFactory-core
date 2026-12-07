import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveNodeExecPath } from "./runtime-paths";

const mocks = vi.hoisted(() => ({
  existsSync: vi.fn(),
  app: {
    isPackaged: true,
    getName: vi.fn(() => "KalFactory"),
  },
}));

vi.mock("node:fs", () => ({
  existsSync: mocks.existsSync,
  readFileSync: vi.fn(),
}));

vi.mock("electron", () => ({
  app: mocks.app,
}));

vi.mock("electron-log/main", () => ({
  default: { warn: vi.fn() },
}));

vi.mock("@openkals/server", () => ({
  spawnProcess: vi.fn(),
}));

const originalPlatform = process.platform;
const originalExecPath = process.execPath;
const originalResourcesPath = process.resourcesPath;

function setProcessRuntime(input: {
  platform: NodeJS.Platform;
  execPath: string;
  resourcesPath?: string;
}): void {
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: input.platform,
  });
  Object.defineProperty(process, "execPath", {
    configurable: true,
    value: input.execPath,
  });
  Object.defineProperty(process, "resourcesPath", {
    configurable: true,
    value: input.resourcesPath,
  });
}

describe("runtime-paths", () => {
  beforeEach(() => {
    mocks.app.isPackaged = true;
    mocks.app.getName.mockReturnValue("KalFactory");
    mocks.existsSync.mockReturnValue(true);
    setProcessRuntime({
      platform: "darwin",
      execPath: "/Applications/KalFactory.app/Contents/MacOS/KalFactory",
      resourcesPath: "/Applications/KalFactory.app/Contents/Resources",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setProcessRuntime({
      platform: originalPlatform,
      execPath: originalExecPath,
      resourcesPath: originalResourcesPath,
    });
  });

  it("uses the macOS Helper executable for packaged daemon node launches", () => {
    expect(resolveNodeExecPath()).toBe(
      "/Applications/KalFactory.app/Contents/Frameworks/KalFactory Helper.app/Contents/MacOS/KalFactory Helper",
    );
  });
  it("can still find a legacy Helper when its main executable name is retained", () => {
    setProcessRuntime({
      platform: "darwin",
      execPath: "/Applications/KalFactory.app/Contents/MacOS/open-Factory",
    });
    mocks.existsSync.mockImplementation((file) => String(file).includes("open-Factory Helper.app"));
    expect(resolveNodeExecPath()).toContain(
      "Frameworks/open-Factory Helper.app/Contents/MacOS/open-Factory Helper",
    );
  });
});
