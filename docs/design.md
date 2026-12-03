# Design

Tokens — every color, font size, weight, spacing step, radius, icon size — live in `packages/app/src/styles/theme.ts`.

This design system governs openKals/open-Factory host chrome and first-party orchestration surfaces. It is not a template for products built by Factory. A generated product owns its design system in its target workspace. Derive that system from the product's users, problem, market or category, supplied references, platform, accessibility needs, and existing brand. Factory theme tokens, fonts, marks, geometry, wording, and example layouts are not product inputs unless the approved product brief independently names them.

---

## 1. Character

Quiet Factory — Lemon is the default theme family. Its stored `auto` preference follows the system light/dark setting. `light` and `dark` select one mode explicitly. A fresh profile and an invalid or removed saved value resolve to `auto`; every valid saved theme remains unchanged during an upgrade.

The working surface stays neutral so code, conversations, and decisions carry the weight. Ground is Paper `#FAFDF7` in light and Ink `#14120D` in dark. Sidebar, menus, and grouped rows are Panel `#F1F4EB` in light and Shop `#2A2519` in dark. Primary text is Ink on light and Paper on dark. Body text is `#41443B` / `#D2CDBD`. Captions are `#666A5C` / `#A39D8A`. Hairlines are `#DEE3D5` / `#3A3628`.

Lemon zest `#F5C518` is the one filled accent on a screen: one primary action or one decisive result. The label on Lemon is Ink. Tangerine `#FF5A1F` is the one send-back or failure fill. The label on Tangerine is Ink. Extra failures use Rust `#C2410C` text in light and Tangerine text in dark, on a neutral row. A screen with no decision uses no accent fill.

Shared controls, navigation tiles, menus, tooltips, and Settings groups use 8px corners. Menu rows use 4px corners; compact menu sheets use 12px top corners. Keep structural seams square with the `none` token. Home entry cards use 14px corners; [Agent Factory](factory-floor.md) uses scoped 5px station-card corners. The shared message composer uses 12px corners and restrained elevation. [Role prompts](settings-ui.md#agent-role-prompts) keeps its 8px controls and restrained editor elevation. Wiki's Reading Room uses 8px document navigation, mode controls, and editor corners; source details stay collapsed beneath the reading canvas. Group with a Ground-to-Panel fill change. A 1px hairline divides sections and rows. Keyboard focus is the only outline: 2px in the theme's primary text color, with a 2px offset; soft role controls use the contrast-tested passive-neutral text token. Ordinary cards, menus, and sheets have no shadow.

Normal UI, forms, field labels, buttons, and controls use the platform system font by default: `system-ui, sans-serif` on web and desktop, `System` on iOS, and `sans-serif` on other native platforms. Wiki titles, document headings, body text, navigation, and editing controls all use that same interface role and follow the App font preference. Limit the reading measure rather than enclosing each document in a card. Wiki keeps the Document Library prototype's type hierarchy and spacing, with interface-family headings: document titles and section labels use structural weight, while body and secondary text stay normal. Keep its semantic metrics together in the Factory typography module for both native and HTML rendering; window width changes layout, not type size. App base-size preferences still scale that hierarchy. Brand moments retain the separate display role: `Georgia, serif` on web and desktop, `Georgia` on iOS, and `serif` on other native platforms.

Preserve nonempty App font selections. Interface, data, and display families come from the common theme's `fontFamily` roles. Appearance updates the interface and code selections without replacing the display role; plugin typography and brand-heading styles consume that same display token. Wiki uses the interface token and must not carry the display-font bypass marker. Display is a separate semantic role, not a second App font preference. Bundled Instrument Sans and Young Serif retain their licensed family names and remain available as explicit choices; do not register their bytes as System or Georgia. IBM Plex Mono is limited to machine-oriented IDs, ports, revisions, timestamps, and station metadata. Terminal and editor font choices remain independent.

In the app, the mark is the boxless stack: three isometric slabs with a Lemon top (`packages/app/src/components/quiet-factory-lockup.tsx`), the same stack the boot loader assembles. It sits on the screen's ground colour in both themes; do not put it back in a box. The lockup pairs it with the distribution's brand name. The repository app icon stays the launcher and dock icon only. [Distribution](distribution.md) owns `open-Factory` versus `openKals` naming and the technical-identity boundary. A provider mark may render only when an in-repo manifest records the exact asset's source and redistribution rights. Every other provider uses the neutral generic icon beside its text name. The five built-in forge views currently use the neutral `GitPullRequest` glyph; their removed marks had no such record.

Functional content color stays inside the exhaustive registry in `packages/app/src/styles/functional-color-boundaries.ts`. Every exception records its `surface`, `role`, and `reason`: terminal output, syntax, diff content, charts, browser or media content, camera or scanner overlays, and operating-system-owned controls. A content-boundary marker does not exempt host-owned controls or overlays inside it; classify their paint separately. Camera and scanner reticles use a high-contrast neutral treatment unless an accessibility requirement needs an operating-system color. Native controls may keep platform styling when replacement would reduce accessibility or platform correctness. Approved provider marks follow their asset manifest instead of this content exception. Content color does not paint rows, pane headers, navigation, or other app chrome. Semantic status text and marks follow [Status pills and badges](#13-status-pills-and-badges). `packages/app/src/styles/quiet-factory-color-budget.test.ts` rejects unapproved palette, accent-text, accent-line, status-fill, and chrome colors. The real terminal and diff browser tests retain the registry plus computed color observations so a screenshot alone is not treated as classification evidence.

Selection is a 2px Ink bar. Working, waiting, and done stay readable from the label, icon, order, and activity when the screen is grayscale. Motion never carries state by itself. Reduced motion keeps the active ring and label while stopping the working-path pulse in `packages/app/src/agent-stream/working-path.tsx`.

| Obsolete chrome                  | Quiet-factory role                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------------------- |
| Cream `#F9F8F6`                  | Paper Ground `#FAFDF7`                                                                          |
| Charcoal `#303841` primary text  | Ink `#14120D`                                                                                   |
| Green working or success fill    | Green status text and marks on a neutral surface; no semantic fill                              |
| Charcoal primary button          | Lemon fill, Ink label                                                                           |
| Red page action                  | Neutral page action; Tangerine only on the confirm or the one failure fill                      |
| Forced branded interface font    | Platform system font by default, preserving the user's App font and base size                   |
| System mono for labels           | IBM Plex Mono; terminal and editor fonts stay independent                                       |
| Hard-edged controls and overlays | Shared small radii; structural seams stay square and platform-owned masks retain their geometry |
| Enclosing card border            | Panel band and a hairline between rows                                                          |
| Decorative shadow                | Opaque Panel; the shared message composer and role prompt editor have restrained elevation      |

The app is calm so the user's work is not. Every visual decision serves either _act on this_ or _understand this_.

Home leads with the available Build Something New and Work on a PR routes as two neutral rounded cards. Only the first card's arrow carries Lemon. Chat, folder, and import are text-and-icon shortcuts; setup, pairing, and additional plugin entry points remain reachable below without equal-weight cards. If Factory is unavailable, omit its cards rather than showing inert placeholders. Keep the repository-owned icon and distribution-specific product name.

Consistency comes from component reuse, not from hand-matching styles across surfaces. A row in the projects list, a row in settings, and a row in a modal are the same component, not three implementations that happen to look alike. When two surfaces do the same semantic thing in two different ways, one of them is wrong.

---

## 2. Component reuse

A semantic element used in three or more places is a primitive. One of a kind is a screen.

Primitives live in `packages/app/src/components/ui/` and `packages/app/src/components/headers/`. Card and row layout live in `packages/app/src/styles/settings.ts`. Section structure lives in `packages/app/src/screens/settings/settings-section.tsx`.

A pressable styled to look like a button is wrong; the button is `<Button>` (`packages/app/src/components/ui/button.tsx`). A bare `<Text>` styled to look like a section header is wrong; the section header is `<SettingsSection>` (`packages/app/src/screens/settings/settings-section.tsx`). A custom `Modal` for a confirmation is wrong; the confirmation is `confirmDialog` (`packages/app/src/utils/confirm-dialog.ts`). A hand-rolled overflow menu is wrong; the menu is `<DropdownMenu>` (`packages/app/src/components/ui/dropdown-menu.tsx`). A hand-rolled status pill is wrong; the pill is `<StatusBadge>` (`packages/app/src/components/ui/status-badge.tsx`).

Before adding a new component, read `components/ui/`. The primitive usually exists.

---

## 3. Hierarchy

Hierarchy is conveyed through weight and color, not size. Most interface text is `fontSize.base`; compact metadata and hints use `fontSize.sm`. The distinction between a row's primary line and its secondary line is `foreground` versus `foregroundMuted`.

The authored ramp uses a 14px base. New native installs default to 15px; web and desktop default to 14px. The Appearance **Base size** setting is the rendered `fontSize.base` value and scales the rest of the UI ramp proportionally. Code size remains independent.

Weight has three tiers, applied by role:

- **Screen titles** — the title in app chrome — use `<ScreenTitle>` (`packages/app/src/components/headers/screen-title.tsx`), which renders `fontSize.base` at weight `400` on compact and `300` on desktop. The New workspace hero is the only larger product title; it uses `fontSize["2xl"]` (`packages/app/src/screens/new-workspace-screen.tsx`).
- **Structural labels** use `fontWeight.medium`. This applies to section labels above a stack of rows (`packages/app/src/components/agent-list.tsx:519-523`, `packages/app/src/components/keyboard-shortcuts-dialog.tsx:63-67`), form field labels above an input inside a modal (`packages/app/src/components/add-host-modal.tsx:19-23`, `packages/app/src/components/pair-link-modal.tsx:24-28`), the title at the top of a modal/sheet/dialog (`packages/app/src/components/adaptive-modal-sheet.tsx:90-94`, `packages/app/src/components/ui/combobox.tsx:1607-1611`, `packages/app/src/components/welcome-screen.tsx:48-53`), action button labels in tight components such as the sidebar callout actions (`packages/app/src/components/sidebar-callout.tsx:218-221`), and inline data emphasis on dense metadata rows (`packages/app/src/git/pull-request-panel/checks-section.tsx:256-259`, `packages/app/src/components/file-explorer-pane.tsx:1115-1122`).
- **Content** uses `fontWeight.normal`. This applies to settings rows (`packages/app/src/styles/settings.ts`), sidebar primary list-item titles (`packages/app/src/components/sidebar-workspace-list.tsx:2680-2686`, `packages/app/src/components/agent-list.tsx:572-578`), `<Button>` text (`packages/app/src/components/ui/button.tsx:80-84`), `<StatusBadge>` text (`packages/app/src/components/ui/status-badge.tsx:42-47`), and `<SidebarCallout>` titles (`packages/app/src/components/sidebar-callout.tsx:175-180`).

The rule, condensed: text that _names_ a surface or a group is `medium`. Text that lives _inside_ a surface or a group is `normal`. Top-of-screen titles are `<ScreenTitle>`, which is lighter still.

Foreground is for the thing being acted on: row titles, section headings, the selected sidebar item. `foregroundMuted` is for context: hints, descriptions, secondary metadata, idle sidebar items, placeholders, status text.

`foregroundExtraMuted` is reserved for passive chrome that must sit behind muted text, such as an always-visible window control or a sheet drag handle. Use the solid token instead of lowering SVG opacity; per-path opacity makes overlapping icon strokes render unevenly. Interactive hover and pressed states return to `foreground`.

Accent is the one CTA per screen. A `<Button variant="default">` filled with `accent` appears at most once across the composed screen, including host and plugin panels. Most screens have zero — settings is mostly toggles and text, the workspace pane is mostly content, the chat composer is the input itself.

Destructive is a confirmation, not a page color. Restart-daemon and remove-host are `<Button variant="outline">` in the row trailing slot; the Tangerine fill only appears inside the `confirmDialog` (`packages/app/src/screens/settings/host-page.tsx:697-700`). Workspace archive opens a confirm dialog before any send-back fill appears (`packages/app/src/components/sidebar-workspace-list.tsx`). The page action stays neutral.

---

## 4. Buttons

The button is `<Button>` (`packages/app/src/components/ui/button.tsx`). It has five variants. Each has one job.

`default` is the one primary action on a screen — filled with `accent`. At most one may appear across host and plugin panels. The primary slot inside an `<AdaptiveModalSheet>` and the highlighted action on the welcome screen are the canonical uses.

`secondary` is the paired action when two actions carry equal weight — filled with Panel (`surface2`). The component default is `secondary`, which matches its frequency in the codebase.

`outline` is the low-frequency action that lives on a row — Panel fill, no border. Restart, Remove, Update on host detail (`packages/app/src/screens/settings/host-page.tsx:585-594`).

`ghost` is structural and non-committal — no border, no fill. Back arrows, header toggles, "Load more" footers (`packages/app/src/screens/sessions-screen.tsx:54-63`), more-affordances. Ghost is used when the affordance is part of the chrome, not a decision.

`destructive` is filled with `destructive`. It only appears inside a confirm. The button on the page is `outline`; the destructive button is the confirm button inside the dialog.

A disabled or loading `default` or `destructive` button cannot own the screen's Lemon or Tangerine area. It resolves to the secondary Panel fill and primary text, then applies `opacity[50]`. Disabled neutral variants keep their neutral treatment and apply the same opacity.

The composed screen owner assigns the primary slot. A host that advertises `supportsPluginPanelPrimaryAction` keeps host-owned composer submits inside plugin panels neutral so the plugin may own the Lemon action. A plugin on an older host keeps its action neutral because the capability is absent and leaves the host composer as the primary. Ordinary composers remain accent by default.

Sizes: `xs` for ultra-tight inline triggers. `sm` for any button sitting in a row. `md` is the page default. `lg` is reserved for large standalone CTAs.

Sizes are a shared contract across control kinds, defined once in `control-geometry.ts`: `xs` = 28px tall with `fontSize.sm` labels, `sm` = 32px with `fontSize.base`, `md`/`lg` = 44px with `fontSize.base`. `<SegmentedControl>` (`packages/app/src/components/ui/segmented-control.tsx`) takes the same `xs`/`sm`/`md` sizes — a segmented control next to a `<Button>` of the same size always matches in height and label size. Shared geometry owns their small radii. Its segments run one padding step tighter than a button, because the gap between segments already reads as padding. The selected segment is a Panel fill with `foreground` text. Thin chrome such as the file toolbar uses `xs`; settings rows use `sm`. Never shrink a control's font or padding locally to fit a context — if the context needs a smaller control, the size tier is missing or the wrong one is in use.

A `<Pressable>` wrapping a `<Text>` is a sixth variant. It is wrong. `<Button>` accepts `style`, `textStyle`, `leftIcon`, `disabled`, `size`, and `variant`.

---

## 5. Borders

Hairlines divide rows and chrome. Editable text fields may use a 1px neutral
hairline on all sides so their hit area stays visible on Ground and Panel. Do
not extend that enclosure to cards or content blocks. Fields have no shadow except the shared message composer.

A logical block of related rows is a Panel band on Ground. The card primitive is `settingsStyles.card`. Rows after the first carry `settingsStyles.rowBorder` — a single top hairline. The first row never has one. The same divider pattern appears in the keyboard-shortcuts dialog rows (`packages/app/src/components/keyboard-shortcuts-dialog.tsx:74-83`).

A list that is itself the page content — sidebar items in `sidebar-workspace-list.tsx`, the workspace list, the agent list (`packages/app/src/components/agent-list.tsx`) — uses spacing and surface. The selected sidebar row adds a 2px Ink bar.

Pane chrome and major page headers use a single bottom hairline (`packages/app/src/app/_layout.tsx:1052-1055`). Menus use an opaque Panel surface with 8px corners; compact menu sheets use 12px top corners and square bottom seams. Structural dialog framing keeps its own geometry. These surfaces have no shadow.

Keyboard focus is a 2px outline in the theme's primary text color, offset 2px.
Soft role controls keep that width and offset with `foregroundExtraMuted`, whose contrast against Ground and Panel is at least 3:1 in light and dark. It is the only outline; the resting field hairline remains a border during focus.

Platform-owned geometry stays round: operating-system window controls and icon masks, the switch track and thumb, and the overlay scrollbar. The switch thumb may keep its small platform shadow. Use shared radius tokens for controls and overlays; keep `none` for structural seams. Rounded Settings groups must not clip descendant keyboard-focus outlines. Tooltip spacing belongs to its surface, not its trigger; changing it must not change the target's hit area.

---

## 6. Pickers

Five primitives. The pick is determined by option count, the need to search, and how the picker is anchored.

`<DropdownMenu>` is for a small fixed set anchored to a trigger. Theme picker, kebab menus on workspace and project rows (`packages/app/src/components/sidebar-workspace-list.tsx:684-770`), row "more" menus. Items can be async (`status: "pending"`) and can include destructive entries. Under ~10 options where the user knows what they're looking for.

`<Combobox>` is for a large or searchable list. Host switcher in the sidebar footer, model selector in the composer, branch switcher in the workspace header (`packages/app/src/components/branch-switcher.tsx`). The user types to find the option, or the list is long enough to scroll.

`<ContextMenu>` is for right-click and long-press on a target. The row is the trigger; there is no visible affordance. Used for incidental actions on workspace rows in the sidebar (`packages/app/src/components/sidebar-workspace-list.tsx`).

`<AdaptiveModalSheet>` is for a focused task. Multi-field forms (`packages/app/src/components/add-host-modal.tsx`, `packages/app/src/components/pair-link-modal.tsx`, `packages/app/src/workspace-labels/manager-modal.tsx`), confirmations with detail, anything that earns a backdrop. Bottom sheet on compact, centered card on desktop. Raw `Modal` is wrong for any of these.

`<AdaptiveModalSheet>` owns the presentation. Its content inset — the gutter that puts sheet content on the same rails as the sheet header — and compact bottom safe-area padding are the sheet's, not the caller's. A caller declares layout intent through `contentStyle` and never branches on form factor to add its own margins. If a sheet's first snap point is shorter than its header, content, and safe-area clearance, raise that snap point rather than moving the sheet container.

`confirmDialog` is for destructive yes/no and imperative confirmation. Promise-based: `await confirmDialog({ destructive: true, ... })`. Anything where a wrong click loses work.

Three themes is `DropdownMenu`. Thirty hosts is `Combobox`. A label and a value is `AdaptiveModalSheet`. "Are you sure?" is `confirmDialog`.

---

## 7. Density and rhythm

Settings detail pages and any list+detail content sit inside a centered column that fills the pane up to 1040 wide (`packages/app/src/screens/settings/settings-detail-layout.ts`). A desktop window is used instead of left as two empty margins, and a row's label and control stay within one glance. Form modals carry their own narrower content frame (`packages/app/src/components/add-host-modal.tsx`).

Workspace and chat surfaces use the full width — these are working surfaces, not reading surfaces. The composer carries `MAX_CONTENT_WIDTH` from `packages/app/src/constants/layout.ts` to keep lines readable while letting the workspace pane fill the rest.

Sections sit apart. `<SettingsSection>` owns its own bottom margin; the next thing is wrapped in another `<SettingsSection>`. The agent-list `sectionHeading` carries the same `marginTop`/`marginBottom` rhythm (`packages/app/src/components/agent-list.tsx:759-766`). Adding `marginBottom` to a section is wrong.

Cards inside a section sit closer than sections. Rows inside a card touch — only the divider separates them. The rhythm is page → spacious; section → spacious; card → tight.

Rows have generous vertical padding: roughly 16px of content plus 16px of vertical padding for settings rows, 8–12px for sidebar list items where many rows must fit. Compressing rows below the established density to fit more on the screen is wrong. Too many rows means more cards or more sections, not smaller rows.

The whitespace is the design.

---

## 8. Alignment

Things align to their glyphs, not to their boxes. A row's leading icon, its title, and the label of the button in its trailing slot sit on the same rails — the ink lines up, not the padding, not the touch target, not the hover background.

Pick the rails from the content, then hold them. A settings card establishes a leading rail at the icon's left edge and a trailing rail at the last glyph's right edge; every row in that card uses the same two. A row whose icon is absent still starts its title on the leading rail. Indentation is a new rail, not an arbitrary offset.

The pressable is bigger than the glyph, and that is fine. Hit areas grow outward from the aligned content — they never move it. A button that looks two pixels off because its padding is asymmetric is misaligned even though its box is correct.

Optical alignment beats arithmetic when a glyph disagrees with its bounding box. Icons with visual weight on one side, chevrons, and single-character labels usually need a small nudge to look centered. Trust the eye, then leave a comment saying the offset is optical.

One row off the rail makes the whole card look unconsidered.

---

## 9. Responsiveness

Compact-first. The small case is designed; the large case adds chrome around it.

The list+detail pattern is canonical and reused across surfaces. The settings shell (`packages/app/src/screens/settings-screen.tsx`) and the projects screen (`packages/app/src/screens/projects-screen.tsx`) implement it identically:

- On compact: full-screen list with `<BackHeader>` at the top. Tapping a row pushes a full-screen detail with its own `<BackHeader>` that returns to the list.
- On desktop: a 320px sidebar on the left holds the list with `surfaceSidebar` background. The content pane on the right holds the selected detail with `<ScreenHeader>`, `<HeaderIconBadge>`, and `<ScreenTitle>`.

The branching is one `useIsCompactFormFactor()` check at the top of the screen component. The list and the detail are the same components in both layouts; only the framing changes.

The workspace screen (`packages/app/src/screens/workspace/workspace-screen.tsx`) follows a different but parallel rule: tabs collapse on compact, panes split on desktop. The sidebar (`packages/app/src/components/left-sidebar.tsx`) is overlaid on compact and pinned on desktop.

Dense History metadata must respond to its available list width, not only the app's compact breakpoint. A pinned sidebar can leave a desktop window too narrow for fixed project, host, branch, and time columns; stack those fields beneath the title while preserving desktop hover and keyboard access to the timestamp.

History day headings follow local calendar dates and reclassify after local midnight even when no daemon row changes. Search results ordered by relevance stay flat without day headings. Use calendar dates for grouping boundaries; elapsed 24-hour periods cross daylight-saving changes incorrectly.

On a narrow desktop route, app navigation yields to the rendered content topology when the remaining width cannot preserve its center target: Settings keeps its 320px list + 400px detail split, and a workspace Explorer keeps its current visible width plus a 400px center pane. That is a topology decision at the app container, not a second compact breakpoint. Temporary width clamps are render-only; widening restores the user's saved sidebar widths.

Electron window controls are top-corner obstructions, not a compact-layout condition. Rendered surfaces declare which top corners they physically occupy; only those corners receive clearance. Full-window overlays redeclare both corners. A focused split pane owns both corners; if focus restoration temporarily exposes the full split tree, the split boundary reserves one top strip instead of assigning a control rectangle to an arbitrarily narrow leaf. The 720px desktop breakpoint preserves the default 320px sidebar and target 400px center width when the Explorer is closed; it is product policy, not an obstruction gate.

A new list+detail feature copies the settings shell. A new workspace-shaped feature copies the workspace shell. Inventing a third shape happens in design review, not in a PR.

---

## 10. Copy and voice

Sentence case. "Pair a device", "Danger zone", "Restart daemon", "Inject openKals tools", "No sessions yet", "Load more". Proper nouns retain casing — openKals, Beta, Stable, Local. Title case is wrong.

No trailing periods on row titles, labels, or buttons. No trailing period on a single-clause hint: "What happens when you press Enter while the agent is running" (`packages/app/src/screens/settings-screen.tsx:271-272`). Periods exist inside multi-sentence prose: "Restarts the daemon process. The app will reconnect automatically."

Empty-state strings are short noun phrases or short sentences: "No projects yet", "Select a project", "No sessions yet" (`packages/app/src/screens/sessions-screen.tsx:74-76`), "Host not found".

Buttons are imperative: Save, Cancel, Restart, Remove, Update, Install update, Add host, Load more. In-flight labels are present-participle with a literal three-dot ellipsis: "Saving...", "Restarting...", "Removing...", "Loading...".

Error copy is direct. "Unable to remove host" (`packages/app/src/screens/settings/host-page.tsx:697`), not "Sorry, we couldn't remove the host." Recovery instructions are concrete: "Wait for it to come online before restarting." Errors describe state; they do not editorialize.

Dictation shows partial transcription while recording. Finishing from the pointer or touch UI inserts the completed transcript into the composer for review; the normal Send, Steer, or Queue action then shows how it will be used. Call the processing state "Transcribing", not "Formatting", because no formatter runs. Realtime voice keeps the last recognized utterance visible until the next utterance begins.

Terminology:

- Workspace, never "checkout".
- Host, except where the user-facing concept is the daemon process itself ("Restart daemon").
- Project, not "repo" or "repository".
- Provider, not "model provider".
- Session and agent are distinct: a session is a historical entry in `sessions-screen.tsx`; an agent is a live entity in the workspace.

---

## 11. States

Loading is inline by default. `<LoadingSpinner size={14} color={foregroundMuted} />` sits next to the thing it relates to (`packages/app/src/screens/settings/providers-section.tsx:227-231`). Page-level loading is a centered `<LoadingSpinner size="large">` (`packages/app/src/screens/sessions-screen.tsx:69-72`). Card-level loading is a single short line, not a spinner. In-row dropdown items use `<DropdownMenuItem status="pending" pendingLabel="Removing...">`; the menu item handles its own pending state.

Empty states are short noun phrases. Centered, muted, one or two lines. Sessions screen pairs the empty noun with a single ghost button to navigate back (`packages/app/src/screens/sessions-screen.tsx:74-81`); that pairing is the maximum elaboration. Illustrations and CTAs disguised as empty states are wrong.

Inline errors are a single sentence in `sendbackText`, sitting under the field or inside the row it relates to. They stay on a neutral surface and do not add a Tangerine fill.

Page-level alerts — informational notices, success confirmations, warnings, or recoverable errors that need a small visible block on the page — use `<Alert>` (`packages/app/src/components/ui/alert.tsx`). Variants: `default`, `info`, `success`, `warning`, `error`. Every variant uses a square Panel surface without an enclosing border. Default and success use primary text; info and warning use neutral caption treatment; error uses `sendbackText` for its title and icon. Descriptions use `foregroundMuted`. Actions go in the `children` slot as `<Button variant="outline" size="sm">`. One `<Alert>` appears at a time per region.

Sidebar callouts — cross-cutting alerts that apply across the whole app, like worktree setup, Rosetta install, and desktop update available — register through `useSidebarCallouts()` and render in the left sidebar via `<SidebarCallout>` (`packages/app/src/components/sidebar-callout.tsx`). The chrome (top-border-only, full-width action buttons) is tuned for that ~280px column. Canonical sources: `packages/app/src/components/worktree-setup-callout-source.tsx`, `packages/app/src/desktop/updates/rosetta-callout-source.tsx`, `packages/app/src/desktop/updates/update-callout-source.tsx`. Never import `<SidebarCallout>` into a page — that's what `<Alert>` is for.

Imperative errors are `Alert.alert("Error", "Unable to ...")` (the React Native `Alert` API, not this component) for failures that interrupt the flow and have no place on the page.

Disabled state is `opacity: theme.opacity[50]` on the outer pressable. A disabled or loading primary or destructive button first resolves to neutral Panel and primary text. Neutral controls keep their existing neutral colors.

Partial failure (a list mostly fine but one source errored) is a Panel row above the list. Each failure uses `sendbackText`; the list still renders. Do not add a colored enclosing border.

State surfaces at the smallest scope it affects. Field error stays under the field; page error is a banner; flow-stopping error is an `Alert`.

Changing state must not move the layout. A row that grows when its badge arrives, a card that reflows when a count resolves, a list that jumps as data streams in — all wrong. Reserve the space the loaded state will need, so the skeleton, the spinner, and the content occupy the same box. A surface that shifts under the user stops feeling calm.

---

## 12. List rows

The row anatomy is a content column with an optional trailing slot. Inside a card the row is `settingsStyles.row`. Inside a sidebar list the row carries its own padding and stays square. Selection uses a Panel fill and, when more separation is needed, a 2px primary-text leading bar.

Rows that drill into a detail lead with a chevron in the trailing slot (`ChevronRight`, `iconSize.sm`, `foregroundMuted`). The whole row is the `<Pressable>`. Pair-device row (`packages/app/src/screens/settings/host-page.tsx:644-668`), provider row (`packages/app/src/screens/settings/providers-section.tsx:92-132`), project row in the projects list. Chevron means navigation.

Kebab menus (`<DropdownMenu>` with `<MoreVertical size={14} />` trigger) are for actions on the row, not navigation. The trigger uses tight padding, the shared small control radius, and a neutral Panel hover fill. The menu aligns to the row end. Items use `<DropdownMenuItem leading={<Icon size={14} color={foregroundMuted} />} ...>`. Visibility is hover-revealed on web and always visible when the platform or layout cannot hover (`packages/app/src/components/sidebar-workspace-list.tsx`).
A row may carry both a chevron and a kebab when both navigation and row-level actions apply. Chevron sits at the end; kebab sits before it.

Switches and segmented controls also sit in the trailing slot. A row that both navigates and toggles is a `<Pressable>` with a `<Switch>` in the trailing slot — the switch calls `event.stopPropagation()` so the row press does not fire (`packages/app/src/screens/settings/providers-section.tsx:92-132`). Sidebar items that hold a status dot, a count, and a kebab follow the same rule (`packages/app/src/components/sidebar-workspace-list.tsx`).

Selected state on rows in a desktop list+detail uses `surfaceSidebarHover` as the background (`packages/app/src/screens/projects-screen.tsx`). Selected state on rows in the sidebar list uses `surface2` (`packages/app/src/components/agent-list.tsx:819-821`).

---

## 13. Status pills and badges

App chrome presents status with a label, an existing icon where one exists, order, and activity before color. Working/running and verified/completed/succeeded use green status text and marks. Waiting/paused/needs-permission use amber. Failure-driven attention and failed use red. Intentional stopped/archived/idle/unavailable use neutral text and marks. A state with an unknown cause stays neutral until its meaning is known. Provider, agent, project, workflow-stage, and navigation identity do not receive category colors apart from their actual status marks. The one exception is a [pair](pair-split.md): its `pairColors` token marks which agents belong together, on their tabs and pane edges, and carries no state. Reasons for send-back still use `sendbackText` on a neutral surface.

`<StatusBadge>` (`packages/app/src/components/ui/status-badge.tsx`) is the canonical status pill. It uses a square Panel shell; semantic status color belongs to its text and mark, never its shell. Rows and badge backgrounds remain neutral. Status color comes from shared light/dark theme roles, not screen-local hex or direct `palette` access. On fixed black terminal chrome, the compact status badge's 1px border joins its label and dot as a semantic mark; its background remains black. Use accessible on-dark green, amber, and red roles in both app themes.

Agent Factory is a scoped exception for station cards, completed-lane summaries, and its current blocker strip. Those surfaces may use a faint wash derived from the theme's success, warning, or danger role over Ground. Light warning and danger washes use the brighter status-on-dark roles as tint sources; text retains the accessible light-theme role. Keep the status label and mark; color alone cannot identify the state. Queued future stations stay neutral until a recorded blocker applies to them. This exception does not recolor host navigation, menus, ordinary alerts, or reusable status badges. [Agent Factory](factory-floor.md) owns the composition and receipt-evidence rules.

Small status markers may stay circular because their shape distinguishes them from product containers. `getStatusDotColor` (`packages/app/src/utils/status-dot-color.ts`) follows the same semantic status roles as badge text, while filled versus hollow marks, glyphs, and nearby labels preserve meaning in grayscale. A completed inactive marker may use a hairline or disappear when its completed label remains visible. Host connection markers expose their status as an accessible label: online and connecting are filled, offline and idle are hollow, and error uses a failure glyph.

The working path uses green marks for completed and active segments and amber for queued segments. Its halo may pulse without moving layout. Reduced motion stops looping decorative animation, keeps the active ring static, and schedules no pulse frames. The visible label, icon, order, and static ring retain the meaning without color or motion.

Functional content color stays inside the boundaries defined in [Character](#1-character). Status text and marks use only the semantic roles above. PR checks use their status roles; identity swatches and evidence chrome stay neutral unless their content owns an approved functional-color boundary. Semantic and content colors never recolor the surrounding row, pane header, navigation, or action. The zero-or-one Lemon and Tangerine action-fill budgets remain separate from semantic status color.

Shortcut and interactive-link badges are separate from status badges. They stay neutral unless their contained content owns an approved functional-color exception.

---

## 14. Forbidden

- `fontWeight.medium` on row titles, body text, button labels, badge text, or `<SidebarCallout>` titles. Medium is reserved for the structural-label tier described in §3 — section labels, modal/sheet titles, dense metadata emphasis, and tight action labels. Anything else is `normal`. `<ScreenTitle>` is responsive `400/300` and is never overridden.
- `<Pressable>` wrapping `<Text>` to make a button. `<Button>` exists.
- Bare `<Text>` for a section header inside settings. `<SettingsSection>` exists.
- A "Settings" CTA on a detail page. Detail pages are settings; settings is reached from the sidebar, the host entry, or a row's kebab menu.
- The word "checkout" in UI strings or identifiers. The term is "workspace".
- New color tokens or hardcoded hex outside the palette. The contained functional-color boundaries in §13 are the documented exceptions, not a license for surrounding chrome.
- Placeholder text dimmed beyond `foregroundMuted`. No extra opacity, no italics, no ghost-text.
- `onPointerEnter` and `onPointerLeave`. They do not fire on native iOS. Hover uses Pressable's `onHoverIn`/`onHoverOut` gated with `isHovered || isCompact || isNative`.
- Raw DOM APIs without an `isWeb` guard.
- Spacing values outside the scale. `padding: 20` and `gap: 10` are wrong.
- Accent or destructive fill on a disabled or loading action. Primary and destructive actions resolve to Panel and primary text before disabled opacity applies.
- Destructive actions without `confirmDialog`. Restart, remove, and future destructive actions are confirmed. Archive workspace is confirmed only when its worktree backing reports uncommitted changes or unpushed commits; otherwise it archives immediately.
- Bespoke status pills. `<StatusBadge>` is the pill primitive.
- Raw `Modal` for a focused task. `<AdaptiveModalSheet>` is the modal primitive.
- Importing `ActivityIndicator` directly. `<LoadingSpinner>` is the loading primitive.

---

## 15. Canonical surfaces by pattern

| Pattern                                             | Reference                                                                                                                                                                                                                                                                                                |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List+detail (compact stack, desktop sidebar+pane)   | `packages/app/src/screens/settings-screen.tsx`, `packages/app/src/screens/projects-screen.tsx`                                                                                                                                                                                                           |
| Detail card+row                                     | `packages/app/src/screens/settings/host-page.tsx`, `packages/app/src/screens/settings/providers-section.tsx`                                                                                                                                                                                             |
| Section grouping inside a card list                 | `packages/app/src/screens/settings/settings-section.tsx`                                                                                                                                                                                                                                                 |
| Form modal (label + input fields, primary + cancel) | `packages/app/src/components/add-host-modal.tsx`, `packages/app/src/components/pair-link-modal.tsx`, `packages/app/src/workspace-labels/manager-modal.tsx`                                                                                                                                               |
| Destructive confirmation                            | `confirmDialog` invoked from `packages/app/src/screens/settings/host-page.tsx:697-700`                                                                                                                                                                                                                   |
| Centered hero / first-run                           | `packages/app/src/components/welcome-screen.tsx`                                                                                                                                                                                                                                                         |
| Sidebar list (workspaces, hosts)                    | `packages/app/src/components/sidebar-workspace-list.tsx`, `packages/app/src/components/left-sidebar.tsx`                                                                                                                                                                                                 |
| Live list of items with sections (agents)           | `packages/app/src/components/agent-list.tsx`                                                                                                                                                                                                                                                             |
| Historical list (sessions)                          | `packages/app/src/screens/sessions-screen.tsx`                                                                                                                                                                                                                                                           |
| Workspace pane (multi-tab, split)                   | `packages/app/src/screens/workspace/workspace-screen.tsx`                                                                                                                                                                                                                                                |
| Composer / message input                            | `packages/app/src/composer/index.tsx`, `packages/app/src/composer/input/input.tsx`                                                                                                                                                                                                                       |
| Pane chrome with single bottom border               | `packages/app/src/git/diff-pane.tsx`, `packages/app/src/components/file-explorer-pane.tsx`, `packages/app/src/components/terminal-pane.tsx`                                                                                                                                                              |
| Page-level alert (info / success / warning / error) | `packages/app/src/components/ui/alert.tsx`, `packages/app/src/screens/project-settings-screen.tsx`                                                                                                                                                                                                       |
| Sidebar callout (cross-cutting alert)               | `packages/app/src/components/sidebar-callout.tsx`, `packages/app/src/contexts/sidebar-callout-context.tsx`, `packages/app/src/components/worktree-setup-callout-source.tsx`, `packages/app/src/desktop/updates/rosetta-callout-source.tsx`, `packages/app/src/desktop/updates/update-callout-source.tsx` |
| Searchable picker                                   | `packages/app/src/components/ui/combobox.tsx`, `packages/app/src/components/branch-switcher.tsx`                                                                                                                                                                                                         |
| Trigger-anchored menu                               | `packages/app/src/components/ui/dropdown-menu.tsx` (used in `sidebar-workspace-list.tsx`, theme picker)                                                                                                                                                                                                  |
| Right-click / long-press menu                       | `packages/app/src/components/ui/context-menu.tsx` (used in `sidebar-workspace-list.tsx`)                                                                                                                                                                                                                 |
| Headers (back, screen, menu)                        | `packages/app/src/components/headers/back-header.tsx`, `screen-header.tsx`, `menu-header.tsx`                                                                                                                                                                                                            |
