# Pair split

A pair is two agents or AI CoWorkers of one workspace locked side by side, each able to send the other its messages. The prototype is [design/pair-split/index.html](../design/pair-split/index.html); the code is `packages/app/src/pair-split/`.

Pairing is app state only. The daemon and the protocol know nothing about it: everything one agent sends the other is an ordinary user message.

## How it behaves

- **Start a pair** from an agent tab's menu, "Pair with another agent…". The picker lists the workspace's open agents that are not in a pair, and "A new agent". A new agent opens as a draft in the pane beside the first; the pair forms when the draft becomes an agent. For an agent already in a pair, the picker offers only Unpair.
- **Coworkers.** The run header and named tab menu open the same picker. Coworker partners keep their run panels, checklist and documents. **A new coworker** opens its role chooser beside the first run. New runs belong to the selected project; older runs keep their original workspace ownership. Coworker Pair options start folded; expand the chevron for composer targets, session sharing and Unpair. The partner switch stays visible.
- **Several pairs.** A workspace holds up to **Pairs per project** pairs: 2 by default, 1 to 5 in Settings → Factory. An agent is in one pair at a time. At the limit the picker says so and offers nothing. Lowering the setting keeps the pairs you have and only stops new ones.
- **Pair colour.** Each pair takes the first free colour of five, and keeps it while other pairs come and go. Both panes get a faint edge in it (a hairline and inner glow on web, a hairline on native) and both tabs a short mark: an underline on a desktop tab, a bar after the label in the phone tab list. The colours are identity only: never red or amber, never a status.
- **Side by side** where panes can split (wide web and desktop). On a phone and on native there is one pane, so the pair is two tabs and "Paired with X" in the strip switches between them.
- **The strip** above a paired agent's composer names the partner, switches who the composer sends to (this agent, the partner, or both), sends the whole session, and unpairs.
- **Send across** with the send button beside copy under any message. The sheet asks why: Opinion, Review, Adversarial or Instruct, with an optional note and whether to include project context.
- **Received** messages show as a collapsed card: who it is from, why, the ask, and the sent text behind "Show the message".
- A pair ends when you unpair it, or when either agent is archived or its tab is closed. Ending one pair leaves the others alone.

## The envelope

Pair context travels in the user message text because `submittedPromptText` drops structured attachments. A sent message uses a tagged envelope, `<pair-message …>…</pair-message>`, built and read back by `envelope.ts`. The receiving agent reads it as plain instructions; `UserMessage` reads it back to draw the card.

The envelope names the quoted conversation; it does not authenticate the sender. [Multiplayer authorship](multiplayer.md#message-authors) owns recorded actors. The envelope is written for the agent, in English, and is never translated. Change its shape only with a parser that still reads the old one: sent messages stay in chat history.

## Rules nothing enforces

- **Never interrupt the partner.** A bare send interrupts a running turn (the server's default is `interrupt`). `sendPairText` queues the message when the partner is working or waiting on a permission; the host runtime sends it when the agent stops.
- **Composer targets.** "Partner" replaces the send through the composer's `onSubmitMessage`, so attachments on that message are not sent. "Both" sends the words across in `beforeSubmit` and then lets the composer send here as usual.
- **Do not add pair fields to the layout store.** Its saved schema is strict, and a schema change wipes every saved layout. Pairs live in their own store, `pair-split-state`: a list of pairs per workspace key, plus the Pairs per project setting.
- **The saved schema still reads version 1.** Version 1 saved one `{ left, right }` per workspace. The validated storage drops any saved blob that fails `PersistedSchema` in `store.ts`, so the schema accepts both shapes and `normalizeStoredPairs` in `state.ts` turns the old pair into a list of one, with the first colour. Keep reading the old shape until saved data cannot hold it. An older app that loads the new shape drops it and starts with no pairs.
- **The setting is app state.** Pairs per project sits on the Factory settings page because that is where you look for it, but it is saved with the pairs, not by the Factory plugin or on the host. It is not in the app settings blob either: that schema is strict, so a new key there would cost every setting on a downgrade.
- **Pair colours are theme tokens.** `pairColors` in `packages/app/src/styles/theme.ts` holds one `mark`, `edge` and `glow` per pair for light and dark, keyed by name in `PAIR_COLOR_NAMES` order. Keep it a record: on web, Unistyles hands styles a theme whose arrays have no `length`, and an array token crashed the pane. Read them only through `pairColorOf` in `pair-colors.ts`; the colour budget test approves that one read.
- **No prop threading.** A paired pane gets its pair from `PairProvider`; the tab menu opens the picker through `usePairPickerStore`, because menu entries are built outside React.

## Not built yet

Sending a selected part of a message (the envelope and card already handle `kind: "part"`), and a marker on the partner's side for a message typed with "Both".
