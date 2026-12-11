# Public document registry

The machine-facing public-site seam lives in
[`apps/web/src/lib/public-site`](../apps/web/src/lib/public-site). It is the
single source for canonical public paths, sitemap discovery, `llms.txt`,
`llms-full.txt`, capability disclosure, and reusable structured-data input.
Public route content and UI remain owned by their feature modules. The homepage
uses shared positioning from `apps/web/src/lib/product-positioning.ts`, also used
by root metadata defaults and the manifest. The [product brief](product-brief.md)
owns audience, positioning and working public copy; update the implemented strings
and generated summaries together when that direction changes. Keep specialized page descriptions
specific to their supported capabilities. Each public HTML page gets its own
Open Graph and Twitter image from the social card catalog; the layout follows
the [public-site design patterns](design/public.md#search-and-social-previews).

## Contribution interface

A feature contributes one `PublicDocumentSource`. Keep the source beside the
feature's public content, import only the public-site types and
`definePublicDocuments`, and never import an App Router page or the central
`PUBLIC_DOCUMENT_REGISTRY` from the source module.

```ts
import { definePublicDocuments } from '@/lib/public-site/registry';

import type { PublicDocument } from '@/lib/public-site/types';

export const CONNECTOR_PUBLIC_DOCUMENTS = definePublicDocuments('connectors', [
  {
    canonicalPath: '/integrations/github',
    kind: 'connector',
    title: 'GitHub project memory',
    description: 'Turn pull requests, reviews, and releases into cited project history.',
    indexability: 'index',
    dates: { modified: '2026-08-12', reviewed: '2026-08-12' },
    capability: { kind: 'native-ingestion', provider: 'github' },
    sitemap: { changeFrequency: 'monthly', priority: 0.7 },
    structuredData: [
      { type: 'web-page' },
      {
        type: 'breadcrumbs',
        items: [
          { name: 'Integrations', path: '/integrations' },
          { name: 'GitHub', path: '/integrations/github' },
        ],
      },
    ],
    llms: {
      section: 'integrations',
      order: 10,
      summary: 'Native GitHub ingestion for pull requests, reviews, commits, and releases.',
    },
  },
] satisfies readonly PublicDocument[]);
```

After the actual route exists, add the source to the arguments of
`createPublicDocumentRegistry` in
[`documents.ts`](../apps/web/src/lib/public-site/documents.ts). This one catalog
composition edit is the integration seam for sitemap and LLM discovery. Route
modules can resolve their document by canonical path and pass it to
`metadataForPublicDocument` and `buildPublicStructuredData`; serialize JSON-LD
with `stringifyJsonLdForHtml` before embedding it in a script element.
`use-cases`, `compare`, `integrations`, and `how-it-works` contributions receive
their own stable sections in both LLM files. Empty contribution sections are
omitted, so adding the first document is what makes its section appear.
Editorial walkthroughs under `/guides` are registered with the how-it-works
contribution, including Telegram work-group digest and Telegram vs Slack
comparison pages, plus decision-log, company-brain, and shared Claude Code
memory guides. Each
guide’s JSON-LD, `llms.txt` / `llms-full.txt` entries,
and Markdown twins are generated from the same editorial source.
Each public question has one owning page. Other guides, use cases, compare
pages, and integration pages give a one-line summary and a link instead of
repeating the procedure. `/how-it-works` owns capture, Ask, and Approvals.
`/integrations/*` own connector setup. Guides own their search intent.
The FAQ hub at `/faq` reuses pricing, how-it-works, and use-case answers; it
does not invent a second FAQ list. Use cases lead with role pages, each opening with
that role's status question; feature pages sit beside them, and each role page
links to the features it relies on. Work history is part of the team daily log;
it describes filtering the record or Ask by person, not a dedicated personal
recap product. Guide pages under `/guides` are generated from
`EDITORIAL_GUIDES` in
[`components/marketing/editorial`](../apps/web/src/components/marketing/editorial).
Adding a walkthrough there (a dedicated module is fine) is enough for the hub,
sitemap, JSON-LD, Markdown twins, and `llms.txt`.

Use-case documents live beside their shared page content under
[`components/marketing/use-cases`](../apps/web/src/components/marketing/use-cases)
and appear in the footer Use cases column. Compare documents live beside
their shared page content under
[`components/marketing/compare`](../apps/web/src/components/marketing/compare)
and appear under Resources in the footer as head-to-head pages versus Day AI,
Folk, Glean, Geekbot, Suda, MemoryCrow, Achiral, GBrain, and Granola. SEO titles and
descriptions on those vs URLs also name each as a competitor alternative so
people searching `[competitor] alternatives` can land on the cited comparison.
Each comparison owns its page review date and its baseline claim check date.
Set a claim's `reviewedOn` when checking that claim independently. The
comparison page and expanded LLM entry show the same check date.
Notion remains compare-page-free. It is a native sync destination in the
Integrations footer, after Google Drive.
The Integrations header link opens the directory. The footer retains native and
capture destinations, including native HubSpot pipeline sync and Notion page
and database capture. Slack and Telegram retain dedicated pages. Notion covers selected pages and database sources. Unimplemented integrations have no public pages or directory listings. Granola is a native integration with a Connect action, canonical metadata, a social card and a Markdown twin. It appears in the sitemap and LLM document lists. The capability overview belongs to How it works; `/features` redirects there. The integration directory's capability table and both LLM files share the same answers for
native sync, deliberate capture, historical coverage, and
permissions. The agents hub and product-tour documents
are registered with the core public pages. Role and feature use-case documents live under
[`components/marketing/use-cases`](../apps/web/src/components/marketing/use-cases).
The former solution, work-history and CRM URLs redirect to their consolidated
use cases; they are absent from the registry and sitemap. Do not create title-swapped or orphaned
search variants.

Do not register speculative routes. A registry entry asserts that its canonical
route and curated content exist. Tests should fail if a feature removes a route
without removing its entry.

## Field contract

- `canonicalPath` is an origin-relative path with no query, fragment, dot
  segments, or trailing slash except `/`. The deployment origin is resolved by
  the route adapter, so content truth never depends on environment variables.
  Canonical URL generation percent-encodes raw XML and Markdown destination
  delimiters before a route enters sitemap or LLM output.
- `kind` identifies the editorial surface: landing, product, solution,
  connector, guide index, guide, trust, support, legal, or
  machine-readable document.
- `title` and `description` are the canonical discovery copy. Keep both
  single-line and human-authored.
- `indexability` controls discovery. A `noindex` document must set both
  `sitemap: false` and `llms: false`; the registry rejects accidental exposure.
- `dates.modified` is the date the route's public substance last changed.
  `dates.reviewed` is the date a person last checked it against product truth.
  Both are explicit `YYYY-MM-DD` source values. Never derive either from request
  time or build time.
- `capability` is product truth. The provider registry identifies native ingestion. `planned` pages are forced to remain noindex and absent from
  sitemap and LLM discovery.
- `sitemap` supplies frequency and a finite priority from `0` through `1` for
  indexable HTML documents, or is `false` for machine documents and noindex
  pages.
- `structuredData` contains typed inputs for WebPage, CollectionPage,
  TechArticle, breadcrumbs, FAQ, and SoftwareApplication nodes. Set the
  SoftwareApplication `name` to the product entity (`The Timeline`) when a
  document's discovery title describes a page or solution. Optional USD
  `offers` on SoftwareApplication become an `Offer` or `AggregateOffer` using
  the same Free $0 and Team $10 figures as `/pricing`. Team also carries a
  `UnitPriceSpecification` with `unitText` `member / month`. Help index and topic
  pages render their registry JSON-LD. The registry does
  not accept arbitrary JSON-LD blobs.
- `llms` supplies a discovery section, stable order, short summary, optional
  full summary, and optional long-form sections with labeled links or fenced
  code blocks. Help resource links flow into those sections automatically.
  Origin-relative canonical paths (`/help/support`) and internal source-style
  hrefs (`help-guides:/help/integrations`) are resolved with `canonicalPublicUrl`
  against the canonical public origin before validation. Stored destinations
  must still be absolute HTTPS URLs; the validator is not relaxed for http,
  protocol-relative, or script URLs. Set `llms` to `false` when a document
  should not appear in LLM-readable discovery.

## Verification

Add or update focused tests for the feature source, canonical metadata,
structured-data graph, sitemap presence or exclusion, and both LLM text files.
The registry validates duplicate paths, canonical path shape, real dates,
review chronology, discovery policy, sitemap priority, and native capability
names when its source module loads.

## Crawl and indexing policy

`/agents/setup.md` and `/agents/SKILL.md` are machine-readable Markdown routes.
They are registered as public machine documents with `llms: false` so the
hand-authored agent links in `llms.txt` / `llms-full.txt` provide discovery.
Indexable HTML public documents also have Markdown twins at the same path plus
`.md` (`/pricing.md`, `/help/agents.md`, `/faq.md`). Those twins are generated
from the same registry `llms.sections` as `llms-full.txt`, rewritten internally
to `/md/...`, advertised with `rel="alternate" type="text/markdown"` only when
`documentHasMarkdownTwin` is true, and linked from compact `llms.txt`. Noindex pages do not advertise a `.md` URL. When
`llms.fullLabel` is set, the twin H1 is the visible page heading and the lead
is the page summary, not the SEO title or meta description. The homepage has no
twin. `/.well-known/llms.txt`
aliases `/llms.txt`. The compact index starts with product context and routes research, existing-account
setup, new-account setup, and already-connected agents separately. Installation
steps belong in `setup.md`; tool selection and operating rules belong in `SKILL.md`.
Product, guide, integration, pricing, trust, and support links come from the registry.
Use cases, comparisons, and companion references appear under `Optional`. `SKILL.md` is served from
`plugins/timeline/skills/timeline/SKILL.md` and must stay byte-identical.

`sitemap.xml` uses Next.js's default metadata-route caching and is generated at
build time from the public document registry. Registry changes take effect on
the next build and deployment. Its absolute URLs, like prerendered public HTML
(`metadataBase`, JSON-LD), use the build-time origin; changing `AUTH_URL` requires
a rebuild to update them. `robots.txt` remains generated at request time using
the runtime `AUTH_URL`. The web Docker image defaults `AUTH_URL` to
`https://thetimeline.cc` for that build so production pages do not ship
`http://localhost:3000`. Override the build arg for a non-canonical origin.
Both LLM files and the Markdown twins use the configured public origin for
first-party URLs and retain the original destinations of external citations. Run the [Railway origin check](railway.md#deploy-flow)
from the deployed revision once the web release is healthy.

Request-time values that can differ from the Docker build (`SUPPORT_EMAIL`,
`TURNSTILE_SITE_KEY`, `TASK_CATEGORY_UI_ENABLED`, production Turnstile gating)
are not read during prerender. Public pages load them from
`GET /api/public/runtime`. A failed client fetch is not cached; the store
retries on window focus, pageshow, and client navigation. JSON-LD Organization
email stays the canonical
`contact@thetimeline.cc`. `/terms` is request-time so `LEGAL_PUBLICATION_READY`
cannot freeze the unpublished placeholder into static HTML.
`NEXT_PUBLIC_*` analytics and Sentry values are inlined into the client bundle
and must be passed as web image build args.

`robots.txt` allows public search indexing, user-directed retrieval, and the
named public AI crawlers GPTBot, ClaudeBot, Claude-Web, Google-Extended,
Applebot-Extended, and CCBot. Those groups exclude APIs, the authenticated app,
token-bearing invite and verification routes, and the internal `/md/` rewrite
prefix. The remaining bulk collectors `anthropic-ai` and `Bytespider` are
disallowed on all paths. Some providers bundle uses under a single token. For
example, `Google-Extended` covers Gemini training and some grounding, while
`Googlebot` governs Google Search crawling.

Pages that declare `noindex` stay crawlable so search engines can read the
directive and follow redirects. Set canonicals and preview directives on real
public pages. Next.js supplies `noindex` on public 404 responses.

`/agents/provisioning.md` is a machine document linked from setup, excluded from the sitemap and automatic llms registry expansion, with a brief discovery link in llms.txt. The public skill and signed-in skill download read the canonical plugin SKILL.md. Discovery remains useful without an account or connection.

The 2026-11-07 setup/skill update establishes reporting in OAuth consent and finishes first use with a cited task result or an approved brief. `llms.txt` remains the discovery index; reporting controls and operating rules stay in consent, setup and the canonical skill.

Legal consent versions can carry a same-day `.N` revision. Public-document
modified/reviewed dates use only the `YYYY-MM-DD` date portion; the full legal
version remains unchanged for acceptance checks.
