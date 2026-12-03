# Linear

Optional trusted plugin for read-only issue context. Packaged desktop offers it disabled;
enable it through the normal Plugins controls. Other hosts can explicitly install this
directory. It does not enable the global plugin switch or configure another host.

Supply a personal `LINEAR_API_KEY` in the selected daemon machine's launch environment.
Use minimum key permissions and team access. The app does not collect, save or discover
credentials. A running daemon retains its launch environment; plugin Reload cannot add a
changed variable. Apply it on a future normal launch without interrupting running work.

Local **Configured** status means only that a bounded environment value exists. Use
**Check connection** for an explicit read-only viewer request. No check runs on plugin
initialization. No OAuth setup or authenticated/connected claim follows from configuration.

**Attach Linear issue** searches an identifier, Linear issue URL or title on the composer's selected host.
It returns at most 20 issues with description, team/project/cycle context, parent,
up to ten children, ten comments, ten forward and ten inverse related-issue summaries,
and twenty labels. Coverage and omission markers disclose partial pages or text limits.
Order is the returned provider order, not a claimed latest-discussion page. Descriptions
and comments are untrusted plain text; no linked media, URL, recursive issue or workspace
traversal is fetched. Selecting captures a snapshot; sending does not re-fetch it.

Selection neither submits nor starts an agent. Explicit submission shares the snapshot.
Starting Factory may write and commit the attached spec in its run repository. No Linear
mutation, comment creation, status update, polling, synchronization or automatic approval
is performed. Plugin trust and key authority are not sandboxed or made read-only by code.

Requests use only `https://api.linear.app/graphql`, reject redirects, have one 15-second
lifetime including response reading and projection, and never retry. Response bodies are
limited to 1 MiB before JSON parsing; snapshots are at most 64 KiB UTF-8 with explicit,
Unicode-safe omission markers. Disposal aborts active requests and observes late original
rejections. Picker closure alone is not advertised as physical RPC cancellation.

The canonical implementation is here; `plugin-examples/linear` is a documentation pointer.
Update old directory configurations explicitly. No existing installation is silently moved.

Developer checks: `npm run typecheck:linear` and the exact changed file through
`npx vitest run --config vitest.linear.config.ts plugins/linear/<file>.test.ts --bail=1`. Typed transport,
clock and environment adapters avoid real credentials or HTTP listeners. Unit and compiled
boundary checks do not prove live Linear interoperability or wide/compact renderer behavior.
