# Public-site design patterns

The public site helps context-heavy small remote teams and their AI agents
understand shared work memory and how to try it on internal work. The
[product brief](../product-brief.md) owns positioning and the selected opening.
Preserve the official Timeline mark, the public type pairing, one green signal and
source-backed explanations. Start free is the primary action; Take the tour
opens the product walkthrough. Warm paper and near-black are plain,
theme-matched surfaces. Panels are lighter than the paper in light mode, so
content lifts off the page instead of sinking into it; the signal is a deep
green in light mode and bright lime in dark mode.

## Landing narrative

Open with “Your team moves faster than its ticket board.” as the small label
above the heading “Context shouldn’t be a research project.” The second line is
“The decision was made on a call. The update is in Slack. What changed is buried
in an email thread.”, followed by the shared-memory sentence and the primary
actions. Scale the heading so the opening and actions fit together on the first
screen. Then answer what a first-time visitor asks, in this order: what it does
(a three-beat loop: connect where the work happens, Timeline keeps the record,
ask or let your agent ask), one worked example, “Why not just connect Claude to
Slack and GitHub?”, “Isn’t this just another company brain?”, where the memory
comes from, ways to use it, how to organise it, the evidence chain, and roles.

The two objections are section headings in the visitor's own words, each
answered by one side-by-side figure on the pilot example before any prose. The
connector figure runs the same request down two lanes: the agent investigating
sources, and the agent starting from maintained memory. The company-brain figure
sets search results for the pilot beside the single ordered record, then names
three differences: state of work, decided versus proposed, and a record that
moves with the work. Both follow the brief's claim limits: connectors and search
work, and Timeline is described by what it maintains, not by what others lack.

The worked example answers “Where does the pilot stand, and what still
needs to happen?” through three events: a customer call that keeps the pilot on
CSV import until the field mapping is confirmed, the follow-up taken in Slack,
and a revised mapping sent by email. Keep the customer's revised mapping
distinct from a confirmed one. The answer labels accepted state, pending review,
source claims and remaining work separately. The comparison states “Connectors give your agent sources to
investigate. Timeline maintains the decisions, progress and history it can
reuse.” before any protocol detail. The memory section starts from the sources
the team already uses. Use cases are framed as actions (understand why the plan
changed, check a decision's sources, get background for the next task) before
projects, tasks and boards appear as ways to organise the memory. The trust
section is one four-step evidence chain (evidence arrives, original stays
intact, access is checked, changes stay traceable) with the deployment sentence
below it. Three role cards, each led by that role's version of “where does this
stand?”, precede the closing action.

People and agents use the same connected records, history and sources. Agent
notes add attributed evidence on request or under a scoped reporting agreement.
Describe applied history and review exceptions under current workspace policy.
Customer preparation remains an additional use of the same memory. Screenshot
captions must describe the actual captured UI, including the Northstar tour.

The nine-source animation sits beside the hero copy on desktop and follows the
actions on smaller screens. Use quiet curved paths and a slowly rotating
wireframe record mesh. Source logos and capture boundaries carry the meaning. The output is a
compact record summary (“What changed & what’s next” with “Sources attached”),
not a pair of button-like feature labels.
Keep one diagram instance, a keyboard-accessible pause control, offscreen and
hidden-tab suspension, and a static reduced-motion alternative. Extend source
paths into the hero background, faded behind copy. A coordinated twelve-second
sequence feeds source tiles, carries evidence into the record, then sends the
result onward. Leave the mesh unobstructed: no center badge, logo or work-record label.
Use visible junction nodes on the mesh; show Email, Google Drive and Linear
alongside Telegram, Slack, meetings, GitHub, documents and Sentry as surrounding sources. Precompute
the mesh projection without a canvas render loop or 3D dependency. Keep every
moving trace and mesh edge in the same pausable SVG timeline; use
only quiet static routes for reduced motion. Avoid continuous canvas rendering,
blur filters and unrelated particles. Mobile stacks
the diagram after the primary action without removing its source labels.

In the hero, keep the copyable agent setup prompt below the primary actions.
Keep the official client marks, selectable command and a Copy target at least
44px tall. The agents page gives the same command with its account prerequisite.
Use the teammate’s request as the control for each agent example. A webinar
reminder and interview prep brief show how a connected assistant uses decisions
and open work from earlier conversations. Show the response and the two demo
workspace sources that support it together, including on phones.

The pilot chart follows the same source dates as the event list. Link each
outcome to its evidence and distinguish the pending mapping check from the
revised mapping. In the answer, each citation takes keyboard focus to the corresponding
source and highlights the pair.

The pilot example keeps its source details visible alongside the answer on
desktop and stacked on mobile. An “Ask on” control answers the same question as of
each captured event, and “Replay the week” steps through them once. The server
renders the latest answer; earlier moments mark later sources as not captured
yet and show empty answer states as “Nothing yet”. Change highlights follow only
a visitor's choice, never first paint, and reduced motion keeps the step change
without the highlight. Numbered references match the visible source
list. Genuine screenshots from other sample records are framed as separate
product views inside one “See it in the product” showcase: a labelled view
switcher (Timeline, Answers, Daily update, Voice notes, Boards, Company record)
over a single panel that pairs the copy with its screenshot. The switcher is a
radio group that works without JavaScript. Below the desktop breakpoint every
view stays rendered in a horizontally swipeable row inside the page column, with
the next view left partly in frame so the row is discoverable without the
switcher. Put review guidance beside
the relevant evidence and approval visuals.

Secondary-page closing CTAs use one shared closing panel: heading and one
sentence on the left, the action on the right, stacked on phones. Keep the
action near the headline without nested panels, decorative labels or first-run
walkthroughs. The product tour and pricing signup disclosure own the first-run path: create a team, connect one capture source,
then inspect a source-linked record or ask a question. Pricing leads with Start free and no card.
The homepage closing panel pairs the heading and supporting paragraph on the
left with a right-hand action column on wider screens. On phones, the action
follows the copy in a single column. “Start free” and “Open your Timeline”
share the same full-width button placement, with pricing and sign-in links
below “Start free.”

## Evidence and motion

The homepage uses an illustrative, unnamed customer pilot status question. Do
not name the fictional customer there; the tour follows the Northstar handoff
shown in the actual product screenshots.
The Acme rollout supplies fictional context across connector and guide examples.
Keep people, identifiers, records and outcomes coherent.
Real captures may show a different named project; distinguish that screen from
an adjacent story rather than implying a matching before/after result. Do not
recast examples as customer testimonials or measured proof, and avoid repeating
fictional-workspace disclaimers.

Substantive copy and diagrams are server-rendered, and the server HTML is the
finished figure. Hydration never hides the narrative. Motion explains provenance
or hierarchy; backgrounds remain still. Public pages share one motion
vocabulary from the marketing kit:

- Hero copy and its visual rise once on load.
- Sections rise a short distance as they scroll into view. This is a CSS
  scroll-driven animation behind `@supports` and `prefers-reduced-motion:
  no-preference`, so browsers without it, and visitors who ask for less motion,
  get the page fully visible with no script involved.
- Explainer figures step through their parts in order (sources, then the
  record, then the answer) and hold on the finished state. They run only in
  view, show a text Pause/Play control under the figure, and render every step
  at full strength without JavaScript or with reduced motion.

Evidence flows run only in view and pause offscreen. Reduced motion keeps the
complete static explanation and hides decorative packets. Every moving packet
follows the exact visible path; static paths and nodes do not compete with extra
pulse animation. Any repeating motion has a pause control. Scroll progress
updates its own indicator.

The complete four-stage loop lives on `/how-it-works`. Its inputs group
conversations, meetings and documents, and delivery and incidents. Three
representative events lead to a record and a compact assistant exchange across
web, Slack, Telegram, and a connected AI agent. Proposal review remains visible. Wide layouts
use one row, medium layouts a 2 × 2 grid without decorative connectors, and
narrow layouts stack stages. One-shot source-to-answer and external-agent diagrams retain their complete static paths without JavaScript.

## Navigation and destinations

The public header has Product, Use cases, Integrations, Pricing, and Resources.
Product opens How it works, Product tour, and AI agents. Use cases groups its
links under By role (Founders, Consultancies and agencies, Product and team
leads) and then By feature (Catching up, Decisions, Follow-ups, Handoffs, and
Customer context). Resources opens
Guides, Help & setup, Compare, FAQ, and Security & privacy. Help links directly to `/help`. Integrations and Pricing link
directly to their hubs. Desktop and mobile share this hierarchy. Escape closes
the focused disclosure and returns focus to its summary. The mobile disclosure
dismisses nested groups before the outer menu. Dropdowns and the outer menu close
on outside pointer interaction, focus departure, or navigation. Exact child links
mark the current page.

The shared footer keeps the Product, Use cases, Integrations, and Resources
columns. It links to feature details, handoffs, connector setup, questions,
comparisons, enterprise contact, support, and self-hosting. `/faq` gathers the
existing pricing, how-it-works, and use-case answers; it does not add a second
FAQ list. GitHub and the session-aware
account action sit in the brand row. Legal and cookie controls use the bottom row.
The footer uses sentence-case labels and two
columns on phones, with 44px-tall link and cookie-setting targets. Mobile homepage scenes keep 48px vertical padding;
the hero starts at 40px and stacks its evidence example below the opening copy.
Features are explained within How it works. Person-based catch-up belongs in
the daily-update use case, and client handoffs belong in the handoff use case.
Their former URLs permanently redirect, including Markdown counterparts.
Sales/search comparisons stay accessible from Compare rather than global navigation.

`/compare` is a
thin hub for head-to-head pages versus Day AI, Folk, Glean, Geekbot, Suda,
MemoryCrow, Achiral, GBrain, and Granola. Those pages compare workflows on their existing URLs, without extra keyword-swapped
pages or stuffed hero copy. Every competitor fact cites and links the competitor’s
own site. Notion stays under Integrations, never as a vs page.
Works-with pages live under `/integrations` (Linear, Notion, HubSpot, Granola). Linear and Notion have native capture. Both appear in the homepage intake list. The Notion page links
directly to its source panel in Connections. Granola uses the [official spiral icon](https://www.granola.ai/favicon/favicon.svg) from its website across public pages and connection settings. Its setup page uses the same layout with a Connect action and anchored setup, sharing, history, webhook and connection-management sections. Its comparison, Help and directory links lead to that setup owner; Granola appears alongside the other native integrations. Its workflow guide follows a meeting commitment across email, Slack and delivery activity; API-key instructions remain on the integration page, and team-sharing and retention details sit beside folder selection in the walkthrough.
Unimplemented integrations have no public listings or setup pages. The retired MCP guide and `/compare/jira` redirect to the integration directory. Retired `/compare/{hubspot,linear,notion}` URLs permanent-redirect to the matching integrations page.

The old work-record route redirects to How it works and the old CRM routes
redirect directly to Customer calls. The homepage explains a customer pilot's status across a call, Slack and email; the tour follows the fictional Northstar handoff through real product
captures. The homepage hero’s
secondary action opens the tour and provides a placement for a founder
recording when one is available. Product
screenshots live in `apps/web/public/marketing/screenshots` under the filenames
referenced by the public screenshot inventory. Each public slot has matching `<stem>-light.png`
and `<stem>-dark.png` twins from the same fictional seed and framing. The
resolved site theme selects one responsive optimized image after hydration, including
saved Light/Dark overrides and System changes. No variant is preloaded before
the preference is known; the reserved loading frame prevents layout shift.
Each screenshot reserves its aspect box and shows a loading label until painted.
Screenshots are display-only, without links, zoom actions or instructions to click.
Inventory tests require both twins, including legacy unthemed mobile slots.
See the [recapture guide](../../apps/web/public/marketing/screenshots/README.md).
The product tour uses phone captures for Sources, Timeline, project detail,
Approvals, and Ask (`53`–`57` mobile stems) below the `md` breakpoint, keeping
desktop landscape frames on larger viewports. Landscape slots use a 16×10 top
crop; mobile portrait slots keep the full capture so Ask citations stay in
frame. The tour's hero carries a four-step map of the Northstar handoff, and the
walkthrough is a numbered rail: step badge, view name, headline and caption above
each full-width screenshot, then a link to the next step. Each homepage showcase
view pairs a short heading with two brief paragraphs that explain what the
screenshot shows and what someone can do next; landscape frames keep the 16×10
aspect ratio at every width. `/agents` answers the direct-connector question with
the same two-lane figure as the homepage, then pairs the Agent tools screen with
an example of an external agent reading and contributing. The use-case hub
leads with three role cards, each titled with that role's question, then groups
feature cards into three columns: catch-up and decisions, follow-through, and
picking up work. A use-case page runs hero, numbered steps beside an
illustrative example, product view, “Put it to work”, questions, features and
related pages. Referenced screenshot files are
inventory-tested so a missing asset fails CI instead of shipping as a silent
placeholder. Public screenshot URLs carry a hash of the committed PNG bytes so recaptures invalidate optimized variants. Ask
captures are stored examples; captions explain the pictured workflow without
repeated demo disclaimers or implementation noise.
Explain automatic capture within configured source scope and optional explicit
capture. Describe the daily update where it is pictured. Eligible routine
changes can apply under workspace policy and appear in history. Changes that
need a decision go to Approvals. Do not claim WhatsApp, Teams chat, or Slack Connect.

Public pages set headings (H1–H3) in Bricolage Grotesque, text and controls in
Inter, and source metadata in Commit Mono. The signed-in app stays on Switzer,
so the public stacks are replaced only inside the public canvas
(`public-site.module.css`), and the two faces are preloaded from the public
shell and landing page rather than the root layout. Both are self-hosted under
`/fonts` with `font-display: swap`. Social cards still render in Switzer.
Acquisition pages share one heading scale: H1 is 600, section H2 is 500, and
card headings are 500. Those weights live in `--public-h1-weight`, `--public-h2-weight`, and
`--public-card-heading-weight`, applied through the marketing kit's hero,
section and card title classes. Do not
override them with one-off `font-semibold` or `font-medium` on headings.
Every public page is assembled from the marketing kit in
`apps/web/src/components/marketing/kit`: one hero (small label, H1, lede,
actions and an optional figure over a still dot field), ruled sections with a
shared heading block, panels, cards, link rows, the explainer figures and one
closing action panel. A page that needs a new pattern adds it to the kit rather
than styling it locally, and the homepage, header and page column share one
72rem content width. Plain warm surfaces and deliberate whitespace
separate page jobs without repeating the authenticated application's density. Motion must explain provenance or
hierarchy, use transforms and opacity, and opt in only under
`prefers-reduced-motion: no-preference`; the default HTML is a complete static
narrative. Public pages still use one signal and no decorative AI gradients.
Panels use a 14px radius, the rows and tiles inside them 10px, and controls
8px. A soft shadow is reserved for the panels that carry a section: the cited
answer, the comparison, the record showcase, the closing action and the plan
that owns the primary action. Hairlines separate sections and rows; they do
not box every element. The sticky header is translucent over the paper. Connector references cover implemented integrations and
state any remaining availability limits. Links to explanatory pages must not
suggest that the connection itself can be enabled. Cap display sizes so the first
viewport keeps the explanation and main actions visible on landing and connector
pages.
Review dates, implementation labels and indexing state belong in metadata and
the typed content manifest. Visible capability labels explain the available
connection and its capture scope. The directory's hero shows three Acme sources
arriving in one record, then two jump cards to capture and native sync; capture
comes first and both are card grids. Telegram and Slack conversation capture
lead the capture cards; email forwarding,
meeting transcripts, ingest webhooks and websites remain available with their
existing boundaries. Capture details and limits stay in closed native
disclosures. Native provider connectors have descriptive rows with visible Native sync labels. Only implemented integrations appear in the directory. Provider detail pages
supply the specific evidence examples; the directory prioritizes finding a source.
The capability overview gives native sync and activity capture
one short column each on wider screens, with coverage and permission details
grouped below. On phones both groups stack in reading order. Keep the provider
limits one link away and explain that connected Slack channels and Telegram
groups capture new activity automatically.

Slack conversation capture and selected-channel history sync remain separate
contracts. Generic ingest webhooks are evidence-only; meeting capture stores
transcripts rather than raw audio and uses participant notification by default.
Implemented surfaces may still require workspace or provider setup. Connector
detail pages expose local navigation to evidence, captured data, setup and
limits, with early setup guidance near the initial action. Keep complete
permission and recovery details accessible without expanding them by default.

Every public shell uses the landing masthead as one full-width chrome component,
with the same warm public palette, wordmark position, active state, GitHub and
theme controls, and lime account CTA. Signed-in visitors see `Dashboard`;
signed-out visitors see `Sign in` and `Start free` (free / no-card). Session-dependent
content reserves the larger of both states in a shared grid cell from the server
render onward. While the session is still unknown, guest CTAs stay visible and
usable (including with JavaScript disabled) so conversion links are present in
SSR HTML; destination routes redirect already-authenticated visitors. After the
session resolves, only the inactive branch is invisible, inert, and hidden from
assistive technology. Resolving authentication must not move adjacent content,
even when one branch is empty. The shared public canvas
inherits that warm paper palette in light mode and the landing's warm near-black
palette in dark mode, while each page group keeps its own content structure.
Auth-neutral loading and error boundaries keep the same masthead but omit
account actions rather than guessing the visitor's session state.
The landing main landmark remains focusable for skip navigation but suppresses
the browser's page-sized focus outline; interactive controls retain their focus indicators.
The agent setup card and evidence ledger are labelled sections within the landing main content.
Below the hamburger breakpoint the top bar keeps the wordmark, GitHub icon,
primary account action, and a far-right native disclosure with the accessible name
`Menu`. Keep the focus ring. Sign in and the theme control move into the
disclosure at phone widths, where the wordmark steps up a size so it balances
the primary action. In the menu, only the summary of the group that holds the
current page, and the current page itself, carry the active fill.
Native connector labels on the landing page link to their integration detail
pages, while native source badges in public walkthroughs link back to the same
provider truth. The hero’s GitHub icon, link label, and external arrow sit in
one compact row aligned with the primary actions. In the shared header the
GitHub icon sits next to the theme and account controls. The public help shell
and developer docs also link to the source repository. Legal pages use the
shared public shell at reading width (65–70ch).
Public pricing copy explains plans, usage costs, and billing terms in customer language. Keep sandbox rollout status, implementation terminology, and internal launch assumptions in setup documentation rather than the pricing page.

Help uses the same public shell at wide width with a grouped text sidebar. Its
overview opens with a large search field, then a “Start here” row of three
numbered cards (first useful answer, integrations, connect your agent), then the
remaining groups as icon rows. Groups live in one list in `help-content.ts` so
the sidebar and overview cannot drift. Guide and support pages
provide a visible route back to all guides, and the help navigation includes
Back to workspace. Guide icons identify subjects without arbitrary directory
numbers. Integration setup guidance precedes deletion guidance, whose full
retention caveats remain intact. Article bodies may optionally
constrain to a reading measure without forcing the shell narrow.
Agent setup guides may use a bespoke copy-ready pattern: one recommended install
prompt first, narrower skill-only and MCP-only fallbacks, then numbered setup,
usage guidance, and an explicit access FAQ. Copy controls stay adjacent to
their complete prompt or command, secrets never appear in those payloads, and
the guide remains searchable from the Help directory. Expanded setup grids allow
children to shrink; long install controls wrap at phone widths without truncating
commands. Public setup copy controls reserve the larger idle/success label width.
Pointer success may fade the icon and label together for 120ms with
`cubic-bezier(0.22, 1, 0.36, 1)`; keyboard and reduced-motion feedback is immediate.
The existing status announcement, error recovery, and 1600ms reset remain.
Help search and pricing controls use 16px text on phones and retain the existing
desktop density. Help hover/press movement respects reduced motion; homepage
hover lift additionally requires a fine pointer with hover capability.

`/how-it-works` is the plain-language explanation of how Timeline works. It uses
the kit hero, sections and footer width shared by every public page. The hero
leads into three pilot beats (capture, keep current, continue) and then the
full-width animated platform flow; separate trust cards do not repeat that
story. The memory section reuses the homepage's search-versus-record figure, the
next change is a before/after pair of record cards, and the closing action comes
after the questions. The diagram states the capture,
approval, citation, and enabled-MCP boundaries in context, then the next section
zooms into one source-to-answer provenance path. Practical walkthroughs remain
indexable for specific questions, but public navigation and page copy do not ask
visitors to learn an editorial publication, edition, playbook, or dossier
taxonomy.
The legacy `/record` URL permanently redirects to `/how-it-works`; it is not a
second indexable destination.

`/trust` is the public technical security and privacy reference. A compact
introduction leads to local topic navigation: Data & evidence, AI & retention,
Access & deletion, Processors & policies, Assurance, and Deployment. Short facts
and the current independent-assurance limitation are visible near the top.
Question-led sections and flat evidence summaries make policy answers scannable;
exact request controls, processor roles and staff-access details remain in
native disclosures. The data-path section includes what Timeline preserves,
without a second full marketing trust-flow panel. It must distinguish controls
enforced in code from production-account, contract, and certification evidence;
unverified badges and absolute “nothing leaves our servers” claims are
prohibited. Privacy and Terms remain the detailed legal surfaces and cross-link
Trust. A labelled Legal documents group on Trust links to Privacy, Terms, and
Cookies. Public copy describes customer-relevant controls, policies, and limitations;
operator checklists and evidence-collection tasks stay in the internal operating
standard. Once legal publication is ready, `/legal/accept` is an authenticated
blocking interstitial: one explicit acceptance covers the current Terms and
Privacy versions for that person, and protected product access does not continue
until it succeeds. While production publication is withheld, existing signed-in
users retain product access and `/legal/accept` returns them to the product.

Account-entry forms keep input text at 16px on phones and may use the existing
14px desktop density. Inline legal and recovery links stay underlined. A wrong-account
invitation offers an explicit account switch that signs out, clears local session
state, and preserves a validated same-origin invitation destination. Leaving an
invitation is labelled “Not now”; it does not revoke the invite. Suspended-workspace
pages retain public support and sign-out actions. Missing required signup protection
keeps submission disabled and offers the configured support email as a recovery route.

`/cookies` uses the same legal-page reading surface for the exact cookie and
browser-storage inventory. It separates necessary storage, always-on personless
surface-request counts, optional public browser analytics, pseudonymous product
analytics, and reliability monitoring. The first-layer banner names the purpose only, offers equal Accept analytics
and Reject actions, and links Cookie settings. It does not name the vendor.
Cookie settings and the cookies notice name PostHog as the processor, with
purpose and documented retention. The working consent UI never initializes
PostHog before acceptance and never loads browser analytics inside private
workspace routes. Withdrawal stops capture and clears the public PostHog and
attribution state while keeping only the necessary consent-choice record. Every
public footer links the notice and exposes the persistent Cookie settings
control. Public copy calls the fixed-stream totals surface requests, not
visitors or sessions, and notes that bots and retries can contribute.

`/help/support` is both a channel router and the private support form. It sends
account-specific or sensitive requests to the private form/email, reproducible
non-sensitive defects to the structured public issue form, vulnerabilities to
the private security policy, and proposed contributions to the issue-first
contribution guide. Procurement, governance, SSO, SLA, and data-residency
prospects use `/contact/enterprise` instead of the general support form; that
page reuses the support inbox with an enterprise tag, Turnstile, honeypot, and
rate limits. Signed-in support context is disclosed and limited to
server-resolved account/team identifiers and role, a normalized app surface,
release, optional error reference, and bounded browser diagnostics. Never put
that context or workspace content in a GitHub issue. Dashboard desktop and
mobile footers use the same “Help & support” label; shared error states pair
Retry with a contextual Get support action. Saved support requests move focus to
an announced confirmation and expose the reference and any delivery warning immediately.
Pointer-submitted confirmations may fade their heading and instruction together over
160ms with `cubic-bezier(0.22, 1, 0.36, 1)`; references and warnings remain static.
Keyboard and reduced-motion confirmations are instant. Support inputs use 16px text
at phone widths without changing shared private-app input density.

Foundations and shared components: [design system](../../design.md).

### Public pricing

A no-card introduction leads to Free, Team and Enterprise. The hero has no
primary button because the Free plan carries it. Present the usage allowance as
two figures (the free workspace and each paid Team seat) beside a labelled list
of how it is used, counted and refilled. Show Team’s monthly
USD price per member and link Enterprise to `/contact/enterprise`. The three
plans are separate panels that stack on small screens; only the plan with
the primary action takes the signal border and shadow. Explain shared Included usage and the default
processing pause near the plans. Link to billing help for methodology and
fair-use limits. Keep the FAQ focused on purchase and account questions.

The homepage hero, `/agents` page, agent help page, and authenticated Connect
your agent screen share AgentSetupCard and its generic llms.txt setup command. The card
shows Claude, ChatGPT and Codex under the OpenAI mark, and Grok Build under the xAI mark.
Only marks a visitor recognises at tile size as an agent belong in the row. Client-specific setup starts
closed. Long agent instructions remain copyable payloads, never a visible Codex
text wall; advanced setup and access explanations are optional disclosures.

### Secondary marketing layout and policy disclosures

Use-case, integration, Trust and agents pages use `MarketingContainer` at
`max-w-6xl` with responsive gutters. Headings, prose, screenshots, walkthroughs
and related links share the page grid. Prose keeps a shorter reading measure
without narrowing its surrounding section. The homepage owns its independent
layout. Plain Bricolage Grotesque headings, moderate tracking and restrained signal accents
connect these surfaces; legal prose and private app screens retain their own
contracts. Commit Mono identifies timestamps, citations, counts and commands,
not decorative section labels. Use readable sentence-case labels instead of
small, widely tracked uppercase eyebrows. Standalone decorative eyebrows are
not public page scaffolding; retain functional breadcrumbs and source metadata.
Do not add numeric section rails when
sequence does not explain the work.

Use-case details pair a clear outcome and acquisition action with a readable,
semantic example of the work: chronology, daily update, person-filtered record, agreement,
customer, proposed task or handoff. Examples are labelled illustrative and never imitate
clickable product controls. Preserve approval and visibility boundaries in the
example; CRM distinguishes Timeline records from supported external pipeline sync. A full-width, theme-matched product capture follows the explanation,
with further captures and FAQs supporting the specific use case. Keep complete
screenshot frames. The fictional Acme examples and Northstar product captures
remain separate. Source entries may arrive once with a brief transform/opacity
sequence; content is visible by default and reduced motion is static.

Integration details use short benefit headlines, explicit capability labels and
provider-specific evidence previews. Native sync and deliberate capture must be distinguishable in the first viewport.
Provider setup and recovery belong in anchored sections after the value and
example; do not duplicate raw errors or OAuth prerequisites in the hero.
Native pages preserve captured-record lists, provider ownership, permissions,
limits, recipes and FAQ content. Questions are one way to use the work record,
not the whole pitch. Planned integrations show Today and Planned alongside the
introduction and link to available sources, never an unavailable connect flow.
Websites shows capture history before
its concrete scan price. Related tools use compact rows with readable status.

The use-case hub pairs its introduction with an illustrative shared record,
then leads with five concrete jobs. Each link has one job title and a short
outcome, without a second tagline. The integrations hub
leads with capture, native history choices, followed by a
compact two-column directory that stacks on mobile. Planned support is
subordinate and explicitly unavailable. Keep complete capture boundaries in
native disclosures; do not use long connector introductions as directory copy.

Agents follows one illustrative Acme importer task from retrieved context to an
attributed progress note, then offers one copyable setup command. Notes add evidence, not canonical changes. Manual commands, scopes and key details belong in `/help/agents` and machine
setup documents. Show how external agents can read and contribute to Timeline.
How it works follows one reported problem from capture to a linked task, a cited
answer and a later correction. The product tour follows one demo project through
source, project, task and handoff views; captions describe the evidence actually
shown. Native connector pages lead with one worked scenario. Keep supported-record
inventories and customer-relevant limits in disclosures beside concise setup steps.
Put detailed recovery mechanics in the Help reference and link directly to each provider. Do not repeat the scenario in recipe grids or question lists.
Native connector pages retain local section links. Telegram, MCP guides,
works-with pages and Trust keep a compact reading rhythm. Keep one idea per paragraph and
avoid repeating capture, approval and citation explanations. Policy detail uses
closed-by-default `MarketingDisclosure` elements: keyboard-accessible summaries
and complete content in the DOM. Short summaries never strengthen the underlying
promise. Privacy and Terms retain their legal text.

Homepage session metadata switches as one complete row. Signed-in mode keeps
the GitHub link at the left edge without reserving space for hidden pricing
copy. Both row variants reserve their shared height. Closing actions similarly
retain stable geometry when the session resolves.

Inline legal and closing-signup prose links remain underlined without hover.
Long technical values wrap without changing bytes or hiding content. Small
callout labels, homepage dim text and signal text meet 4.5:1 contrast against
their actual surfaces in both themes. Cookie preferences inherit the dialog's
viewport height cap and scrolling, with overscroll contained; all controls and
disclosures remain reachable on short screens. The analytics banner sits below
the public header in normal flow on narrow or short screens. On larger viewports
it floats at the bottom right. Reject and Accept stay equally prominent, and
optional analytics starts only after acceptance. Cookie settings remains a
persistent button with the footer links' typography and treatment.

### Guides directory

`/guides` is the public directory for cross-tool walkthroughs, including Slack
and Telegram capture workflows. Use the shared
editorial shell, a kit hero with a topic jump panel and grouped guide cards.
A guide may opt into one explainer figure from the kit; the company-brain guide
uses the search-versus-record figure, which carries its own illustrative caption. Each
card draws its title, outcome and integrations from the editorial guide model,
and its visible last-reviewed date from the public-document metadata. No search
or filters are needed for the current collection. Guides answer a reader’s question with a short explanation and a worked example.
Group the directory by catching up, recovering decisions, handing over and agent
context. A guide uses only the sections its topic needs: a decision history,
checklist, conversation, product view or source-to-answer diagram. Comparison
tables are optional. Do not require a second hero answer, field inventory,
source-card grid or “Output” column. Keep setup steps short and link to the
owning help page for troubleshooting. Related links are limited to two guides;
help, Trust and How it works are quiet links beside one closing CTA.

The compare hub first sends visitors to the two homepage answers (company brain
and direct connectors) before the head-to-head cards. Comparison pages use the
same public type and spacing with a concise side-by-side workflow table that
stacks into labelled blocks on phones, and fit statements as two panels. Keep first-party references and review dates in a disclosure.
Give each product a practical fit statement. Lead the directory with shared
context, meetings and updates; adjacent sales/search evaluations are secondary.
Keep established URLs until traffic and backlink evidence supports retirement.

Slack, Telegram and updates each have a task-focused setup guide in Help. State
chat audience boundaries before people bind a group or enable shared delivery.
Markdown summaries are explicitly labelled as abridged and link to the complete
HTML page; legal summaries are never presented as the policy itself.

## Search and social previews

Shared homepage positioning lives in `apps/web/src/lib/product-positioning.ts`.
Use it for the hero, root metadata defaults, manifest and homepage registry entry.
Specialized pages retain their own search intent and capability boundaries in the
[public document registry](../public-site-registry.md).

OG and Twitter cards share the 1200 × 630 format, the official mark, Switzer,
near-black background, and lime emphasis. Every public HTML page sets `og:image`
and `twitter:image` to a unique `/social/<id>` PNG that shows that page's title
and section label. Pricing, Product tour, and selected guides also show the
options or steps covered on the page. `/opengraph-image` remains the fallback
for routes without a public document. Static social font subsets and their
generation instructions live in `apps/web/public/fonts/switzer/SOCIAL-FONTS.md`.

## Invitation recovery

Invite links are checked before the sign-in and signup choices appear. Invalid
links direct people to the sender for a replacement. The wrong-account screen
lets a signed-in visitor switch accounts and describes the address to use without
showing it.
