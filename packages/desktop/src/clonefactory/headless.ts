import { readWorkerHardware } from "./hardware.js";
import { probeFactoryModel } from "./model.js";
import { startCloneFactoryWorker } from "./worker.js";

const frontUrl = process.env.CLONEFACTORY_FRONT?.trim() || "http://127.0.0.1:8787";
const token = process.env.CLONEFACTORY_TOKEN?.trim() || "";

if (!token) {
  process.stderr.write("Set CLONEFACTORY_TOKEN to the pairing token from the front.\n");
  process.exit(1);
}

async function main(): Promise<void> {
  const hardware = readWorkerHardware();
  process.stdout.write(`CloneFactory worker (${hardware.badge})\n`);
  process.stdout.write(`Front: ${frontUrl}\n`);
  if (hardware.localTest) {
    process.stdout.write("This is a local test worker. It is not a Mac.\n");
  }
  const model = await probeFactoryModel();
  if (!model.ready) process.stdout.write(`${model.message}\n`);
  startCloneFactoryWorker({ frontUrl, token });
}

void main();
