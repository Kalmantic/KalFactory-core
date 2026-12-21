import { createFileRoute } from "@tanstack/react-router";
import { SiteShell } from "~/components/site-shell";
import { pageMeta } from "~/meta";

export const Route = createFileRoute("/privacy")({
  head: () =>
    pageMeta(
      "Privacy Policy - openKal",
      "Privacy policy for packaged open-Factory and self-hosted openKals.",
      "/privacy",
    ),
  component: Privacy,
});

function Privacy() {
  return (
    <SiteShell width="default">
      <h1 className="text-3xl font-medium mb-8">Privacy Policy</h1>

      <div className="space-y-6 text-white/70 leading-relaxed">
        <p>
          openKals is a self-hosted tool for managing coding agents. Your code stays on your
          machine. Packaged open-Factory and self-hosted openKals collect different things.
        </p>

        <section className="space-y-3">
          <h2 className="text-xl font-medium text-white">Self-hosted openKals</h2>
          <p>
            The CLI, checkout daemon, and other self-hosted installs do not send usage analytics and
            do not use Firebase. They do not phone home.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-medium text-white">Packaged open-Factory</h2>
          <p>
            The packaged desktop app sends allowlisted usage events to PostHog, identified by the
            signed-in email. Those events are closed enums such as application opened, screen
            viewed, factory created, factory started, agent created, factory completed, verification
            completed, output launched, and operation failed. Payloads may include the app version,
            a feature screen name, and short provider or model tokens. They do not include paths,
            prompts, goals, or error strings. GeoIP is off. Desktop-dev sends the same events when
            `OPENFACTORY_ANALYTICS=1`.
          </p>
          <p>
            An optional Firebase account (email or Google) can identify a mobile or browser
            installation. The packaged desktop app requires that account at launch. Signing out of
            open-Factory does not sign out Codex or Claude.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-medium text-white">The relay server</h2>
          <p>
            If you use the optional encrypted relay to connect your phone to your daemon, the relay
            sees:
          </p>
          <ul className="list-disc list-inside space-y-1 ml-4">
            <li>IP addresses and connection timing</li>
            <li>Message sizes</li>
            <li>Session IDs</li>
          </ul>
          <p>
            All messages between your phone and daemon are end-to-end encrypted with
            XSalsa20-Poly1305. The relay cannot read your messages, see your code, or decrypt your
            traffic.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-medium text-white">Third-party services</h2>
          <p>
            openKals wraps agent providers like Claude Code, Codex, and OpenCode. Those tools
            communicate with their own APIs (Anthropic, OpenAI, etc.) using your credentials.
            openKals doesn&apos;t manage or intercept those API calls. Packaged open-Factory also
            uses PostHog for allowlisted usage events identified by the signed-in email, and
            Firebase Authentication for the desktop account.
          </p>
          <p>
            If you use voice features with cloud providers (OpenAI speech), your voice data is sent
            to those services according to their privacy policies.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-medium text-white">We don&apos;t sell your data</h2>
          <p>
            Self-hosted openKals does not collect product usage. Packaged open-Factory sends only
            the allowlisted events above.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-medium text-white">Questions</h2>
          <p>
            If you have questions about privacy, open an issue on{" "}
            <a
              href="https://github.com/Kalmantic/KalFactory-core"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-white/90"
            >
              GitHub
            </a>
            .
          </p>
        </section>

        <p className="text-sm text-white/50 pt-6">Last updated: August 2026</p>
      </div>
    </SiteShell>
  );
}
