/**
 * @template T
 * @param {{analyze:()=>Promise<T>, authority:{dispose:()=>Promise<{cleaned:boolean}>}, scope:{close:()=>Promise<void>}}} ports
 * @returns {Promise<{result:T|undefined,analysisFailed:boolean,cleanup:{authorityClosed:boolean,scopeClosed:boolean}}>}
 */
export async function runOwnedStaticJob(ports) {
  /** @type {T|undefined} */
  let result;
  let analysisFailed = false;
  let authorityClosed = false;
  let scopeClosed = false;
  try {
    result = await ports.analyze();
  } catch {
    analysisFailed = true;
  } finally {
    try {
      authorityClosed = (await ports.authority.dispose())?.cleaned === true;
    } catch {
      authorityClosed = false;
    }
    // Scope cleanup can delete the worker's private files. Retain them whenever
    // the original authority cannot establish that its resources are closed.
    if (authorityClosed) {
      try {
        await ports.scope.close();
        scopeClosed = true;
      } catch {
        scopeClosed = false;
      }
    }
  }
  return { result, analysisFailed, cleanup: { authorityClosed, scopeClosed } };
}
