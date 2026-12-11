import { ArrowRight } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { CTA_MICROCOPY_LEAD } from '@/components/marketing/copy';
import {
  EVIDENCE_FRESHNESS_FAQS,
  EDITORIAL_GUIDES,
  findEditorialGuideByRoute,
  HOW_IT_WORKS_FLOW_SHOT,
} from '@/components/marketing/editorial/content';
import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import { GUIDE_ROUTES } from '@/components/marketing/editorial/guide-types';
import {
  buildHowItWorksStructuredData,
  createHowItWorksMetadata,
} from '@/components/marketing/editorial/metadata';
import { FEATURE_GROUPS } from '@/components/marketing/features-content';
import { TimelineFlowDiagram } from '@/components/marketing/home/timeline-flow-diagram';
import { MarketingContainer, MarketingSectionGrid } from '@/components/marketing/marketing-layout';
import { PreservesStrip } from '@/components/marketing/preserves-strip';
import { MarketingProductScreenshot } from '@/components/marketing/product-screenshot';
import heading from '@/components/marketing/public-heading.module.css';
import { PRODUCT_POSITIONING } from '@/lib/product-positioning';

export const metadata: Metadata = createHowItWorksMetadata();

export default function HowItWorksPage() {
  const featuredGuide = findEditorialGuideByRoute(GUIDE_ROUTES.slackAndDrive);

  return (
    <main id="main" tabIndex={-1}>
      <EditorialStructuredData data={buildHowItWorksStructuredData()} />
      <section data-how-it-works-hero className="border-b border-border">
        <MarketingContainer className="py-16 sm:py-24 lg:py-28">
          <div className="grid items-end gap-10 lg:grid-cols-[1.25fr_0.75fr]">
            <h1
              className={`${heading.h1} max-w-[13ch] break-words text-[3rem] leading-[0.95] tracking-[-0.05em] text-fg sm:text-[clamp(3.5rem,5vw,5.5rem)]`}
            >
              From internal work to shared memory.
            </h1>
            <p className="max-w-[44ch] text-base leading-relaxed text-fg-muted sm:text-lg">
              Choose the internal discussions, documents and tool sources behind a project. Timeline
              connects their captured activity to records and history that people and agents can
              retrieve. Eligible routine changes follow workspace policy; exceptions go to review.
            </p>
          </div>
        </MarketingContainer>
      </section>

      <section data-prepared-memory className="border-b border-border">
        <MarketingContainer className="py-12 sm:py-16">
          <h2 className="max-w-3xl text-3xl font-semibold tracking-tight">
            The memory is more than a list of search results.
          </h2>
          <p className="mt-4 max-w-3xl text-base leading-7 text-fg-muted">
            {PRODUCT_POSITIONING.difference}
          </p>
          <dl className="mt-8 grid gap-6 md:grid-cols-3">
            <div>
              <dt className="font-semibold">Connected records</dt>
              <dd className="mt-2 leading-7 text-fg-muted">
                Projects, tasks and decisions keep structured fields and relationships.
              </dd>
            </div>
            <div>
              <dt className="font-semibold">Source-linked history</dt>
              <dd className="mt-2 leading-7 text-fg-muted">
                Inspect what changed, who contributed it and the evidence behind it.
              </dd>
            </div>
            <div>
              <dt className="font-semibold">Background summaries</dt>
              <dd className="mt-2 leading-7 text-fg-muted">
                Derived summaries explain state and open questions. They may be pending or stale.
              </dd>
            </div>
          </dl>
          <p className="mt-8 max-w-3xl leading-7 text-fg-muted">
            When you ask, retrieval selects relevant records, events and document passages within
            your access. Accepted state, source claims and pending changes stay distinguishable.
            Your connected agent uses the same permitted memory; MCP access alone does not
            automatically inject context into every session.
          </p>
        </MarketingContainer>
      </section>

      <div data-how-it-works-flow className="border-b border-border">
        <MarketingContainer className="py-12 sm:py-16">
          <h2 className={`${heading.h2} mb-4 text-3xl sm:text-4xl`}>
            Follow one reported problem.
          </h2>
          <p className="mb-10 max-w-2xl leading-relaxed text-fg-muted">
            The team keeps the old importer after a failed backfill check. Priya takes validation in
            a meeting, and a related implementation merges on Friday. The decision, progress and
            remaining check stay connected.
          </p>
          <ol className="mb-12 grid gap-8 sm:grid-cols-3">
            {[
              [
                'Capture the evidence',
                'Connect the relevant Slack channel and repository, and add the meeting. Captured messages, transcripts and code activity retain their source and time.',
              ],
              [
                'Keep the work current',
                'The report can become a task. Later evidence adds an owner, a plan and implementation progress. Eligible changes apply under workspace policy; exceptions go to Approvals.',
              ],
              [
                'Continue the work',
                'Ask “Why are we keeping the old importer, and what remains open?” Follow the decision and later progress to their sources, or open the task.',
              ],
            ].map(([title, body]) => (
              <li key={title}>
                <h3 className={heading.cardTitle}>{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-fg-muted">{body}</p>
              </li>
            ))}
          </ol>
          <TimelineFlowDiagram variant="expanded" id="how-it-works-platform-flow" />
          <div className="mt-12">
            <MarketingProductScreenshot
              file={HOW_IT_WORKS_FLOW_SHOT.file}
              alt={HOW_IT_WORKS_FLOW_SHOT.alt}
              caption={HOW_IT_WORKS_FLOW_SHOT.caption}
            />
          </div>
          <div className="mt-12">
            <PreservesStrip />
          </div>
        </MarketingContainer>
      </div>

      <section data-how-it-works-evidence className="border-b border-border bg-surface/45">
        <MarketingContainer className="py-16 sm:py-20">
          <MarketingSectionGrid>
            <div>
              <h2 className={`${heading.h2} max-w-[18ch] text-3xl sm:text-4xl`}>
                The next change belongs to the same story.
              </h2>
              <p className="mt-4 max-w-[64ch] text-base leading-relaxed text-fg-muted">
                A merge tells you the code changed. Backfill validation is still open. When Priya
                records the result, that new evidence can update the work without erasing the
                original decision.
              </p>
              <ol className="mt-8 grid gap-px border border-border bg-border sm:grid-cols-2">
                <li className="bg-bg p-6 sm:p-8">
                  <p className="text-sm font-medium text-fg-muted">Before verification</p>
                  <h3 className={`${heading.cardTitle} mt-3 text-xl`}>
                    Change merged. Follow-up still open.
                  </h3>
                  <p className="mt-3 leading-relaxed text-fg-muted">
                    Ask identifies the merged change and the missing confirmation. The task still
                    needs a follow-up.
                  </p>
                </li>
                <li className="bg-bg p-6 sm:p-8">
                  <p className="text-sm font-medium text-fg-muted">When new evidence arrives</p>
                  <h3 className={`${heading.cardTitle} mt-3 text-xl`}>
                    Check the result. Keep the history.
                  </h3>
                  <p className="mt-3 leading-relaxed text-fg-muted">
                    Capture the validation result or the continuing problem. Review any proposed
                    change that needs a decision, with its sources attached.
                  </p>
                </li>
              </ol>
              <p className="mt-6 max-w-[64ch] leading-relaxed text-fg-muted">
                Your connected agent can read the same permitted context and leave a progress note
                after its work. The next person starts from that record.
              </p>
              <Link href="/help/agents" className="mt-4 inline-flex underline underline-offset-4">
                Connect your agent
              </Link>
            </div>
          </MarketingSectionGrid>
        </MarketingContainer>
      </section>

      <section id="views" className="border-b border-border">
        <MarketingContainer className="py-16 sm:py-20">
          <h2 className={`${heading.h2} text-3xl sm:text-4xl`}>Choose how to explore the work.</h2>
          <p className="mt-4 max-w-2xl leading-relaxed text-fg-muted">
            Ask a question, read an update or open a view. Each starts from the same shared work
            record.
          </p>
          {FEATURE_GROUPS.map((group) => (
            <div key={group.title} className="mt-10">
              <h3 className={heading.cardTitle}>{group.title}</h3>
              <ul className="mt-5 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {group.items.map((item) => (
                  <li key={item.title}>
                    <Link
                      href={item.href}
                      className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
                    >
                      {item.title}
                    </Link>
                    <p className="max-w-sm text-sm leading-relaxed text-fg-muted">{item.body}</p>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </MarketingContainer>
      </section>
      <section>
        <MarketingContainer className="py-16 sm:py-20">
          <MarketingSectionGrid>
            <div>
              <h2 className={`${heading.h2} max-w-[20ch] text-3xl sm:text-4xl`}>
                Start with a question your team already knows how to verify.
              </h2>
              <p className="mt-4 max-w-[64ch] text-base leading-relaxed text-fg-muted">
                Follow a decision, catch up on the day, or give an agent the context to continue.
              </p>
              <div className="mt-10 border-y border-border">
                {EDITORIAL_GUIDES.filter((guide) =>
                  [
                    'decision-log-template',
                    'automate-daily-team-updates-in-slack',
                    'shared-team-memory-for-claude-code',
                  ].includes(guide.slug),
                ).map((guide, index) => (
                  <Link
                    key={guide.route}
                    href={guide.route}
                    className="group grid gap-5 border-b border-border px-1 py-8 outline-none last:border-b-0 hover:bg-surface/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5 md:grid-cols-[2.5rem_minmax(0,1fr)_auto] md:items-center"
                  >
                    <span className="font-mono text-[0.68rem] text-signal">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <div>
                      <p className="font-mono text-[0.62rem] tracking-[0.1em] text-fg-dim uppercase">
                        {guide.nativeConnectors.join(' + ')}
                      </p>
                      <h3 className={`${heading.cardTitle} mt-3 max-w-3xl text-2xl sm:text-3xl`}>
                        {guide.title}
                      </h3>
                      <p className="mt-3 max-w-3xl text-sm leading-7 text-fg-muted sm:text-base">
                        {guide.summary}
                      </p>
                    </div>
                    <span className="inline-flex items-center gap-2 text-sm font-semibold md:justify-self-end">
                      Read walkthrough
                      <ArrowRight
                        aria-hidden="true"
                        className="size-4 motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
                      />
                    </span>
                  </Link>
                ))}
              </div>
            </div>
          </MarketingSectionGrid>
        </MarketingContainer>
      </section>

      <section className="border-y border-border bg-surface">
        <MarketingContainer className="grid gap-8 py-16 sm:py-20 lg:grid-cols-[1fr_auto] lg:items-end">
          <div>
            <p className="text-sm font-medium text-fg-muted">Start with the answer</p>
            <h2 className={`${heading.h2} mt-5 max-w-3xl text-3xl sm:text-4xl`}>
              Start with one channel.
            </h2>
            <p className="mt-5 max-w-2xl text-base leading-7 text-fg-muted sm:text-lg">
              Use one piece of ongoing work, a relevant source, and a question whose answer you can
              check.
            </p>
          </div>
          <div className="flex flex-col items-start gap-4 lg:items-end">
            <Link
              href="/sign-up"
              className="inline-flex min-h-12 items-center gap-6 rounded-sm bg-signal px-5 font-semibold text-signal-fg outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              Start free
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
            <p className="max-w-xs text-sm leading-6 text-fg-muted lg:text-right">
              {CTA_MICROCOPY_LEAD}{' '}
              <Link
                href="/pricing"
                className="underline decoration-border-strong underline-offset-4 hover:decoration-fg"
              >
                See pricing
              </Link>
            </p>
            <Link
              href={featuredGuide.route}
              className="rounded-sm text-sm font-semibold text-fg underline decoration-border-strong underline-offset-4 outline-none hover:decoration-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              Read the first walkthrough
            </Link>
          </div>
        </MarketingContainer>
      </section>
      <section className="border-t border-border" aria-labelledby="evidence-faq">
        <MarketingContainer className="py-16 sm:py-20">
          <h2 id="evidence-faq" className={`${heading.h2} text-3xl`}>
            When evidence changes
          </h2>
          <div className="mt-8 max-w-3xl">
            {EVIDENCE_FRESHNESS_FAQS.map((faq) => (
              <details key={faq.question} className="border-b border-border py-5">
                <summary className="cursor-pointer font-medium">{faq.question}</summary>
                <p className="mt-3 leading-relaxed text-fg-muted">{faq.answer}</p>
              </details>
            ))}
            <Link href="/help/capture" className="mt-6 inline-flex underline underline-offset-4">
              How answers handle newer and conflicting evidence
            </Link>
          </div>
        </MarketingContainer>
      </section>
    </main>
  );
}
