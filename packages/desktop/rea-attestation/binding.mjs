import { resolvePackagedReaRuntime, describeRuntime } from "../src/daemon/rea-runtime.js";
import { createSignatureAttestor } from "./signatures.mjs";
import { createBindingSession } from "./binding-core.mjs";

// Build-owned bundled namespace. The parent-verified sealed install is the
// bootstrap trust precondition; hashes cannot authenticate mutable same-UID files.
export const bindingVersion = "runtime-binding-v1";
/** @param {import('../rea-runtime/runtime-binding.mjs').RuntimeAdmission} admission
 * @param {import('./binding-core.mjs').ConstructionPorts} ports
 * @returns {Promise<import('../rea-runtime/runtime-binding.mjs').RuntimeSession>} */
export function createSession(admission, ports) {
  return createBindingSession(
    admission,
    ports,
    {
      resolvePackagedReaRuntime,
      describeRuntime,
      createSignatureAttestor,
    },
    "child",
  );
}

/** Trusted parent composition must authenticate this sealed module before import.
 * @param {import('../rea-runtime/runtime-binding.mjs').RuntimeAdmission} admission
 * @param {import('./binding-core.mjs').ConstructionPorts} ports
 * @returns {Promise<import('../rea-runtime/runtime-binding.mjs').RuntimeSession>} */
export function createParentSession(admission, ports) {
  return createBindingSession(
    admission,
    ports,
    {
      resolvePackagedReaRuntime,
      describeRuntime,
      createSignatureAttestor,
    },
    "parent",
  );
}
