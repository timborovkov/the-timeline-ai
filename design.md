# The Timeline — Design System

This is the visual and interaction contract for the product. If a screen
disagrees with it, fix the screen. Intentional changes update the relevant
contract in the same change.

Read these core rules, then the reference sections relevant to your change:

- [Component contracts](docs/design/components.md): shared controls, collections, feedback, citations, and toasts.
- [App screens](docs/design/app.md): workspace screens, installed-app behavior, and administrative controls.
- [Public pages](docs/design/public.md): public navigation, feature discovery, and walkthrough patterns.
- [Decision history](docs/design/decisions.md): archived rationale, including superseded choices; not required reading for routine UI work.

Keep universal rules here and specialized requirements in their owning reference.
Do not repeat requirements or append implementation histories to current contracts.

## Direction

**Human meaning first; evidence and technical detail one click away.** The
Timeline presents shared work memory: concise enough to scan, rigorous enough to
trust, and explicit about its evidence when a person asks for it. The
[product brief](docs/product-brief.md) owns positioning, audience and working
public copy; this document owns how the product presents that memory.

The evidence-driven identity remains structural through the timeline
chronology, citations, inspectors, and audit disclosures. It is not expressed
by exposing database implementation details in ordinary product views.

### Product language

- **Event history** is the immutable sequence of captured source events.
- **Evidence** is source material backing a generated claim or proposed change.
- **Updates** are scheduled briefings delivered to a member’s email or DMs.
- **Workspace brief** is the daily report of recent timeline activity on Home.
- **Handoffs** are evidence-backed context packs for a teammate or stakeholder.
- **Operational memory** is durable, queryable work state derived from history.
- **Signal classes** (internal) split events into communication, captured
  work, and pulses so the product can relate evidence without treating every
  source event as a model prompt. Intentional captures stay communication.
  Curated documents are reference knowledge, not a fourth class. Timeline
  **event class** is the presentation family (communication, work record,
  pulse, incident, artifact, schedule), not signal class: a Drive
  file-changed ping can be a pulse for ingest and an artifact for the
  inspector. Do not put either label in ordinary chrome.
- **Work hubs** (internal) are the tasks, projects, people, and artifact
  clusters that events from different surfaces attach to. Ordinary chrome
  still names the task or project, not "hub." Proposal chrome should show the
  attached client or project when one was qualified; it should not invent a
  "hub" label. Channel and board names that uniquely name a client are qualify
  evidence, not chrome.
- **Memory grade** (internal) is the hub's role: goal, work, finding, or
  mention. Ordinary chrome still names the task or company. Do not add a
  second importance slider; `priority` 1–4 stays urgency on goals and work.
- **Artifact clusters** connect evidence that describes the same real-world
  work while keeping evidence association separate from source authority.
- **Approval-backed state** is durable work state accepted through authorized
  human review or the workspace’s automatic approval policy. How events become
  that state is
  [`docs/relational-memory.md`](docs/relational-memory.md).

Count chrome: Moments mode counts **moments**; All events,
source filters, and technical disclosures count **source events**. Moment rows
do not show competing signal chips; the inspector uses **evidence items** for
conversations and an **Activity** log for pulses. Do not show competing moment
and raw-event totals in the same chrome.

Prefer concrete customer language over internal architecture terms. A user
should understand what happened, what needs attention, and what they can do
next before seeing how the system represented it.

## Core rules

- Every route has exactly one `<h1>`.
- Switzer is the default face for navigation, headings, body, labels, statuses,
  buttons, and form controls in the signed-in app. Public pages use their own
  pairing, owned by [public pages](docs/design/public.md).
- Commit Mono is reserved for timestamps, citation markers, shortcuts, counts, code,
  filenames, and recognizable public external identifiers such as `TL-101` and
  `PR #42`.
- Internal database identifiers are implementation details. UUIDs, hashes, raw
  event IDs, output IDs, payload references, source references, cursors, and
  JSON appear only in a closed `TechnicalDetails` disclosure or an explicit
  audit export. Team → General is the exception for support: the workspace id
  and slug are readonly copyable fields, not ordinary chrome.
- Sentence case is the default. Uppercase is limited to short audit/index codes
  and literal citation syntax.
- One green primary action per view. A secondary action is outline, ghost, or
  link treatment.
- Controls use a 6px radius and content panels 10px. The shell sheet uses 14px.
- Pills are for person avatars, filters, prompt suggestions, evidence links, and compact state toggles only.
- Content surfaces use a hairline border or one background step. They do not
  use shadows. Shadows are reserved for menus, dialogs, sheets, and overlays,
  plus the soft `--shadow-sheet` on the shell sheet and Home's Ask field.
- Dashboard sections, page headers, form groups, and empty states use spacing
  rather than top/bottom framing rules. Do not stack borders on nested wrappers.
  Keep hairlines for dense data rows, sticky chrome, tabs, and control boundaries;
  a filled collection group header needs no additional horizontal rules. Loading
  states follow the same boundary treatment as the loaded view.
- Dashed borders are prohibited.
- Dense rows are welcome, but metadata is subordinate to the human title.
- Async mutations announce progress and outcome with a viewport-sticky toast.
  Route banners are for durable page-level failures, not the result of a click
  that already left the viewport.
- Collection indexes, queues, and directories use `CollectionRow` density.
  Nested card grids and three-column review layouts are not collection chrome.
- No gradients, emoji as interface symbols, or extra chromatic accents in the
  authenticated product. The public landing concept diagram may use a single
  signal-colored sweep gradient for the capture → memory motion.

## Color

The palette is warm paper with green-tinted ink and one green signal. Light
mode uses a deep green for text and fills; bright lime is the same signal in
dark mode and a small highlight in light mode. Tokens live in
[`globals.css`](apps/web/src/app/globals.css).

| Token                        | Purpose                                                                                                 |
| ---------------------------- | -------------------------------------------------------------------------------- |
| `--shell`                    | Desktop frame behind the sidebar and the main sheet                                                     |
| `--bg`                       | Main sheet and page background                                                                          |
| `--surface`                  | Panels, cards, inspector                                                                                |
| `--surface-2`                | Hover, inputs, selected neutral surfaces                                                                |
| `--border`                   | Hairline separators                                                                                     |
| `--border-strong`            | Focus and emphasized boundaries                                                                         |
| `--fg`                       | Primary text                                                                                            |
| `--fg-muted`                 | Supporting text                                                                                         |
| `--fg-dim`                   | Non-essential metadata; light-mode lightness 0.50 to preserve small-text contrast on all three surfaces |
| `--signal` / `--signal-soft` | Primary action, active route, citation                                                                  |
| `--signal-bright`            | Lime highlight for the active-route marker; never text on light surfaces                                |
| `--danger`                   | Failure, destructive state, overdue work                                                                |
| `--status-progress`          | Active, doing, and in-progress work                                                                     |
| `--status-review`            | Proposed, pending, and review states                                                                    |
| `--status-success`           | Done, shipped, and complete states                                                                      |

Collection status color is muted and always paired with a glyph and readable
label. Outside collection status metadata, success and informational states
remain neutral unless action is required. Danger is not used for incomplete,
paused, or merely noteworthy work.

## Typography

Both families are self-hosted. `next/font/local` declares and preloads them with
`font-display: swap` and supplies metric-adjusted fallbacks. Do not declare or
preload the same files again from `/fonts`: the second URL downloads them twice.
Do not use `display: optional`, which can leave a visit on the system fallback.

Public pages set headings in Bricolage Grotesque and text in Inter, preloaded
from the public canvas. Their fallbacks are hand-tuned per weight in
`public-site.module.css`, with a separate scale for page titles because
Bricolage narrows at display sizes. `ch` follows whichever face is showing, so
a first-screen measure in `ch` shrinks while the fallback shows; give those the
loaded face's width instead, as the kit hero title does. The first screen must
not move when the faces arrive; a line further down can still rewrap.

- **Switzer:** display, interface, body, forms, and prose in the signed-in app.
- **Commit Mono:** timestamps, citations, counts, shortcuts, code, filenames,
  and public external keys.

| Role                         | Font and size                                                                    |
| ---------------------------- | -------------------------------------------------------------------------------- |
| Page title                   | Switzer 600, 24px default / 18px object, task detail, and collection variant     |
| Auth and help marketing hero | Switzer 600, 32px mobile / 48px tablet / 60px desktop                            |
| Public acquisition display   | Bricolage Grotesque 600 H1, 500 H2, 500 card headings over Inter text; owned by [public pages](docs/design/public.md) |
| Section heading              | Switzer 600, 16px                                                                |
| Body and controls            | Switzer 400–600, 14px                                                            |
| Secondary metadata           | Switzer 400, 12px                                                                |
| Technical value              | Commit Mono 400, 12px                                                            |

Use 1.35 line height for dense rows, 1.55 for normal interface copy, and 1.65
for long-form prose. Article text is limited to 65–70ch.

## Layout and navigation

The authenticated product keeps nine primary destinations: Home, Timeline,
Ask, Work, Documents, Meetings, Connections, Usage, and Team.

- Desktop and mobile primary navigation keep that destination order in three
  labeled groups: Overview (Home, Timeline, Ask), Workspace (Work, Documents,
  Meetings, Connections), and Manage (Usage, Team). Collapsed rails retain the same
  order and expose every destination through its icon label and tooltip.
- On desktop the sidebar sits directly on `--shell` without a dividing rule.
  The main column, including the shell header, is one bordered `--bg` sheet
  with an 8px inset. On mobile the sheet fills the viewport without a frame.
  The active destination is a `--bg` tile with a lime marker and a green icon.
- Expanded sidebar: 240px. Collapsed rail: 56px. The product mark uses the
  same 12px inset as primary destinations and links to Home (`/app`). Fold and
  unfold is a quiet chevron, not a boxed panel glyph.
- Shell header: 48px. Its search field is a borderless `--surface` control
  capped at 36rem, with the shortcut hint at its trailing edge.
- Account menu destinations have leading 16px Lucide icons; Agent provisioning
  uses `Bot`. Its page pairs a compact grant form with a grants/activity column
  on wide screens, stacking on mobile. Empty collections use `EmptyState`;
  grants use `CollectionRow` with readable expiry dates and explicit status.
- Guest access lives under Team members for workspace owners and admins. Guests open a separate Shared work view with explicitly shared notes and live tasks and projects or published snapshots. Guests can search or ask about shared work. See [guest access](docs/design/app.md#guest-access).
- The shell owns consistent page gutters: 16px on mobile and 32px on desktop,
  with a centered `max-w-6xl` content container. Collection indexes (Work tabs, Timeline, Documents, Meetings) mark their frame with
  `data-app-width="collection"`. Their section bands and row separators extend
  to the main pane edges while labels, controls, and row content retain the
  bounded inner width. Empty and loading states retain the same content width.
  Home and Work overview use `data-app-width="overview"`: a left-aligned 80rem
  cap with primary work and a narrow context column at wide widths, stacked on
  smaller screens. On desktop, Home reserves the expanded sidebar's footprint
  when the rail folds so its content position and column widths stay stable.
  Forms, settings, and reading views keep the default cap without decorative bleed.
- Full-canvas chat and boards may opt into full bleed. The shell supplies their
  available height, including banners; routes do not subtract a fixed header
  height from the viewport or cancel shell gutters with negative margins.
  Tasks keep the same canvas in loading, populated, and filtered-empty states. Timeline opts into
  flush-top so its sticky `CollectionToolbar` can sit under the 48px header;
  date bands follow its measured height when controls wrap;
  do not hide main padding with a negative sticky `top`.
- Provider-created chat sessions use a compact `TG`, `SL`, or neutral `EXT`
  badge in desktop and mobile history. Web-created sessions remain unbadged;
  provider identity must not replace the human-readable session title. Each
  row shows last-activity age; archive stays hidden until hover or focus on
  desktop. A search field under New chat filters history. The Ask heading keeps
  the selected title on the same row and does not show a session count. It uses
  the collection header band (48px, 18px title) with its rule running to the
  history sidebar; the shell gutters apply to the conversation below it.
- Native provider sheets lead with actionable recovery. When Slack event delivery awaits verification, show the channel test and app setup action. Granola account recovery names the API key replacement. Team sync and Your accounts use expandable summaries, with team sources first when available. Connection settings contain visibility and maintenance controls. Saving account sharing preselects newly shared sources for the current admin’s review. Only the explicit team sync action activates them. GitHub team sync shows the import window beside the source choices. Admins can save a longer window there to request older activity.
- Connections lists implemented providers without roadmap placeholders. Granola is available without a rollout switch and uses the Connections sheet for API-key entry and replacement. Folder sharing opens an explicit team-sharing confirmation with a history choice before admin activation. Capture includes summaries and available transcripts; the confirmation explains exclusions, that Granola summaries may incorporate private notes, and retained history. Workspace-key setup directs admins to Granola’s separate Workspace API keys screen. Key replacement pauses capture and directs the owner to review and reactivate sources.
- Task, object, and board previews, inspectors, and Connections drawers share the modal `Sheet` reading surface:
  fixed to the viewport, up to 48rem (768px), full-width on smaller screens.
  Opening or closing an overlay must preserve the underlying page width and
  scroll position. Use history updates for panel URLs, not native hash scrolling.
  Keep a wrapping header and close control above an independently scrolling body;
  secondary descriptions wrap and row metadata stacks inside panels. Focus is
  contained, Escape dismisses, and closing restores focus without scrolling.
- Work routes share `WorkSubnav`: Overview, Pinned, Objects, Tasks, Boards,
  Calendar, Updates, Approvals. Collection tabs sit flush against the following
  toolbar or group; Calendar uses 24px below tabs before its standalone controls,
  and creation and merge forms retain breathing room. Loading states mirror the
  same header alignment, tab spacing, toolbars, and row geometry.
- Approvals supports selecting visible proposals or all matching pages. Bulk decisions show the processed count while the queue updates, then one summary of what was accepted, merged and still needs a decision.
- Competing versions of one task share a row led by the newest, and the preview offers the choice between them. A proposal that cannot apply without a decision sits under Needs you with a plain reason and its fix in the preview. Danger color is only for faults on our side.
- Bulk editing in a selection bar offers every field a row can edit, each as its own menu in the row's field order. Picking a value applies it to the selection at once; do not pair a property picker with a value picker and an Apply button. A field that does not fit the whole selection stays openable and says why. Task lists order groups by urgency: In progress, Blocked, Open, Backlog, then closed work.
- Objects cleanup is a quiet toolbar action beside New object. It opens a review
  dialog with a pending count and an explicit empty state, rather than adding
  a separate strip above the list. Objects and Tasks use the full collection
  canvas with compact chrome.
- Object and task previews use the same detail rail, at least 36rem (576px), growing to 55% of the content width
  on wide screens and a focus-managed bottom sheet below 1280px. Keep the title,
  pin, close, and full-width, quiet outlined “Open object” action together at the top.
- Billing settings and Usage share the Included usage bar, its reset date,
  and the explanation of what pauses. Show stored bytes as a usage quantity. Only AI and native meeting capture draw on the shared allowance. See the
  [billing presentation contract](docs/design/app.md#billing-benefits-and-recorded-charges).

- Team settings use URL-backed `SettingsNav`: Members, General, Preferences,
  Visibility, Email, Exports, and admin-only Billing and Advanced.

The `IndexStrip` is restricted to explicit audit/operator views. Timeline uses
a sticky collection toolbar under the 48px shell header instead of an index
strip or loaded-count heading. Its Moments / All events control is a pressed-state
toggle that switches in place and keeps the URL in sync, not a page navigation.
The view follows the URL, so links, Back and Forward restore the view they name;
a view opened for the first time shows the feed skeleton until its page loads.

## States and responsive behavior

Inline warnings and errors use a content-width label that wraps on small screens. Group actionable inline errors in a compact panel. Lead with the message and a danger icon, then align the first recovery action’s text with the message. Use quiet text controls for retry and technical details.

- Loading skeletons mirror the live page structure and announce busy state.
  Collection routes use the collection header skeleton and `CollectionRowsSkeleton`.
  Timeline uses the current time-rail row. Connections and Team members use
  collection rows, not card placeholders.
- Same-route navigations (query-string tabs, filters, sort, pagination and row
  selection) keep the current screen until the server responds, so they show
  pending feedback instead of a skeleton: the clicked link takes full text
  color at once and pulses after 150ms, and the page's results region is marked busy
  at once and dims after the same delay. Row selection leaves the list undimmed.
  Reduced motion keeps the dim and drops the pulse. Use `ParamLink`,
  `PendingRegion` and `useNavigationTransition` from `navigation-pending.tsx`.
- Errors retain route context, explain the failure, and offer a specific retry.
  Mutation failures also toast; they do not rely on a scrolled-away page banner.
- Empty states use shared `EmptyState`: sentence case, one explanation, a quiet
  dim icon, and an action only when the person can create or recover.
- All screens work at 320px, tablet, desktop, dark mode, and 200% zoom without
  document-level horizontal scrolling.
- Authenticated-product motion connects state changes: 120ms popovers, 180ms
  dialogs, 220ms drawer entry and 150ms exit, and 220ms group disclosures.
  Route replacement uses a brief 120ms opacity change without remounting page
  content. Reduced motion removes spatial travel and route animation, using
  short opacity changes for overlays. Shared state selectors in `app-motion.css`
  own entry and exit, including retained Radix close states. Public acquisition motion follows the
  transform/opacity and reduced-motion contract in
  [public pages](docs/design/public.md).

## Accessibility

- Semantic HTML and heading order come first.
- All controls are keyboard reachable and have visible `:focus-visible` state.
- Dialogs and sheets trap focus, close with Escape, and restore trigger focus.
- Active navigation uses `aria-current`; selected settings/work sections remain
  understandable without color.
- Citation syntax gets a human screen-reader label.
- Inline row disclosures, such as an expanded Timeline moment, expose
  `aria-expanded` and `aria-controls`, collapse with Escape, and return focus to
  their toggle.
- Critical state never uses `--fg-dim` and never relies on color alone.
- The first interactive element is a visible-on-focus skip link.

## Testing checklist

For every changed surface:

1. Assert one `<h1>`.
2. Verify UUID-only fixtures do not leak into rendered product labels.
3. Tab through controls and close overlays with Escape.
4. Check 320px, tablet, desktop, 200% zoom, light, and dark.
5. Check reduced motion and stable font loading.
6. Test loading, failure, empty, and populated states.
7. Keep a **small** deterministic visual set for high-value seeded routes
   (Linux Chromium only). Do not expand the matrix for every surface/theme;
   prefer layout/behavior assertions for the rest.

### Board import controls

From an active source, **Import and keep in sync** opens a source and board picker with a preview. Offer boards that accept the imported object type. Show the source title beside the matched Timeline record and any status change before confirmation. Show an unavailable mapped lane inline with the replacement picker. Explain an owned field where its proposed match would appear. Once saved, mark the source as syncing and link to its board. A synced card identifies the provider beside the controlled field, links to the source when available and gives admins a way to stop syncing. When the import board is private, other viewers see only that the task status is synced. On the card and full object, show each related event with its reason and a link to the evidence. Label wording-based discussion matches as possible and include the transcript offset when available. Keep unrelated card controls editable. [Import workflow](docs/setup/integrations.md#import-and-keep-in-sync)
