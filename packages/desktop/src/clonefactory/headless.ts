import { readWorkerHardware } from "./hardware.js";
import { startCloneFactoryWorker } from "./worker.js";

const frontUrl = process.env.CLONEFACTORY_FRONT?.trim() || "http://127.0.0.1:8787";
const token = process.env.CLONEFACTORY_TOKEN?.trim() || "";

if (!token) {
  process.stderr.write("Set CLONEFACTORY_TOKEN to the pairing token from the front.\n");
  process.exit(1);
}

const hardware = readWorkerHardware();
process.stdout.write(`CloneFactory worker (${hardware.badge})\n`);
process.stdout.write(`Front: ${frontUrl}\n`);
if (hardware.localTest) {
  process.stdout.write("This is a local test worker. It is not a Mac.\n");
}

startCloneFactoryWorker({ frontUrl, token });
