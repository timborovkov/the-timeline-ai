import { ArrowRight, Plus } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { SEE_IT_FIRST_HREF, SEE_IT_FIRST_LABEL } from '@/components/marketing/copy';
import {
  EVIDENCE_FRESHNESS_FAQS,
  EDITORIAL_GUIDES,
  findEditorialGuideByRoute,
  HOW_IT_WORKS_FLOW_SHOT,
} from '@/components/marketing/editorial/content';
import { GUIDE_ROUTES } from '@/components/marketing/editorial/guide-types';
import {
  buildHowItWorksStructuredData,
  createHowItWorksMetadata,
} from '@/components/marketing/editorial/metadata';
import { FEATURE_GROUPS } from '@/components/marketing/features-content';
import { TimelineFlowDiagram } from '@/components/marketing/home/timeline-flow-diagram';
import { MemoryVsSearch } from '@/components/marketing/kit/explainers';
import kit from '@/components/marketing/kit/kit.module.css';
import {
  ArrowLink,
  PageHero,
  PublicSection,
  SectionHeading,
} from '@/components/marketing/kit/page-hero';
import { PreservesStrip } from '@/components/marketing/preserves-strip';
import page from '@/components/marketing/product-pages.module.css';
import { MarketingProductScreenshot } from '@/components/marketing/product-screenshot';
import { MarketingCtaBand, StartFreeLink } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { ProviderLogo } from '@/components/provider-logo';
import { PRODUCT_POSITIONING } from '@/lib/product-positioning';

export const metadata: Metadata = createHowItWorksMetadata();

const PILOT_SOURCES = [
  { logo: 'google-meet', time: 'Mon', text: 'Pilot call, added as a meeting' },
  { logo: 'slack', time: 'Tue', text: '#pilot, a connected channel' },
  { logo: 'email', time: 'Fri', text: 'Customer email, forwarded' },
] as const;

type RowState = 'accepted' | 'pending' | 'claim' | 'open';

interface RecordRow {
  state: RowState;
  label: string;
  value: string;
  cite?: string;
}

const TASK_ROWS: readonly RecordRow[] = [
  {
    state: 'accepted',
    label: 'Why it exists',
    value: 'Stay on CSV import until confirmed',
    cite: '01',
  },
  { state: 'pending', label: 'Pending review', value: 'Avery as owner, due Friday', cite: '02' },
  { state: 'claim', label: 'Progress', value: 'Revised mapping received, not checked', cite: '03' },
];

const BEFORE_ROWS: readonly RecordRow[] = [
  { state: 'claim', label: 'From the source', value: 'Revised mapping received', cite: '03' },
  { state: 'open', label: 'Still to do', value: 'Check it against a test import' },
];

const AFTER_ROWS: readonly RecordRow[] = [
  {
    state: 'claim',
    label: 'New evidence',
    value: 'Avery’s note with the check result',
    cite: '04',
  },
  {
    state: 'pending',
    label: 'Pending review',
    value: 'Proposed change to the task, sources attached',
  },
  {
    state: 'accepted',
    label: 'History',
    value: 'The original decision stays on the record',
    cite: '01',
  },
];

const MEMORY_PARTS = [
  {
    title: 'Connected records',
    body: 'Projects, tasks and decisions keep structured fields and their links to each other.',
  },
  {
    title: 'Source-linked history',
    body: 'See what changed, who contributed it and the evidence behind it.',
  },
  {
    title: 'Background summaries',
    body: 'Derived summaries describe current state and open questions. They can be pending or stale.',
  },
] as const;

const GUIDE_SLUGS = [
  'decision-log-template',
  'automate-daily-team-updates-in-slack',
  'shared-team-memory-for-claude-code',
];

function RecordCard({
  title,
  kind,
  rows,
}: {
  title: string;
  kind: string;
  rows: readonly RecordRow[];
}) {
  return (
    <div className={kit.record}>
      <div className={kit.recordHead}>
        <span>{title}</span>
        <span>{kind}</span>
      </div>
      <dl className={kit.recordRows}>
        {rows.map((row) => (
          <div key={row.label}>
            <dt>
              <span className={kit.stateDot} data-state={row.state} aria-hidden="true" />
              {row.label}
            </dt>
            <dd>
              {row.value}
              {row.cite ? (
                <span className={kit.cite} aria-label={`Source ${Number(row.cite)}`}>
                  [{row.cite}]
                </span>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export default function HowItWorksPage() {
  const featuredGuide = findEditorialGuideByRoute(GUIDE_ROUTES.slackAndDrive);

  return (
    <main id="main" tabIndex={-1}>
      <StructuredDataScript data={buildHowItWorksStructuredData()} />
      <PageHero
        data-how-it-works-hero
        kicker="How it works"
        title="From internal work to shared memory."
        lede="Choose the discussions, documents and tools behind a project. Timeline turns what arrives into records and history that people and agents can ask about, each linked to its source."
        note="Eligible routine changes apply under workspace policy. Anything that needs a decision goes to review."
        actions={
          <>
            <StartFreeLink className={kit.button} />
            <ArrowLink href={SEE_IT_FIRST_HREF}>{SEE_IT_FIRST_LABEL}</ArrowLink>
          </>
        }
      />

      <div data-how-it-works-flow>
        <PublicSection aria-labelledby="pilot-title">
          <SectionHeading
            id="pilot-title"
            split
            title="Follow one pilot."
            lede="On a customer call, the team keeps the pilot on CSV import until the field mapping is confirmed. Avery offers to take the follow-up in Slack. A revised mapping arrives by email on Friday."
          />
          <ol className={kit.beats}>
            <li className={kit.beat}>
              <div className={kit.beatStage}>
                <ul className={kit.sourceStack} aria-label="How each source was captured">
                  {PILOT_SOURCES.map((source) => (
                    <li key={source.logo}>
                      <ProviderLogo src={`/connectors/${source.logo}.svg`} size="xs" />
                      <time>{source.time}</time>
                      <span>{source.text}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <span className={kit.beatNumber}>1</span>
                <h3 className={kit.beatTitle}>Capture the evidence</h3>
                <p className={kit.beatBody}>
                  Connect the Slack channel, add the call, and forward or CC the customer email to
                  your team address. Each one keeps its source and time.
                </p>
              </div>
            </li>
            <li className={kit.beat}>
              <div className={kit.beatStage}>
                <RecordCard title="Confirm the field mapping" kind="Task" rows={TASK_ROWS} />
              </div>
              <div>
                <span className={kit.beatNumber}>2</span>
                <h3 className={kit.beatTitle}>Keep the work current</h3>
                <p className={kit.beatBody}>
                  The mapping check can become a task. Later evidence adds an owner and progress.
                  Eligible changes apply under workspace policy; exceptions go to Approvals.
                </p>
              </div>
            </li>
            <li className={kit.beat}>
              <div className={kit.beatStage}>
                <div className={kit.bubble}>
                  <p className={kit.bubbleQuestion}>
                    Where does the pilot stand, and what still needs to happen?
                  </p>
                  <p className={kit.bubbleAnswer}>
                    Still on CSV import. Avery offered the follow-up, and the revised mapping has
                    not been checked.
                    <span className={kit.cite}>[01]</span>
                    <span className={kit.cite}>[02]</span>
                    <span className={kit.cite}>[03]</span>
                  </p>
                </div>
              </div>
              <div>
                <span className={kit.beatNumber}>3</span>
                <h3 className={kit.beatTitle}>Continue the work</h3>
                <p className={kit.beatBody}>
                  Ask where the pilot stands. Follow the decision and later progress to their
                  sources, or open the task.
                </p>
              </div>
            </li>
          </ol>
          <p className={page.figureCaption}>Illustrative example.</p>
        </PublicSection>

        <PublicSection rule={false} className={page.flush} aria-label="The platform flow">
          <TimelineFlowDiagram variant="expanded" id="how-it-works-platform-flow" />
          <div className={page.after}>
            <MarketingProductScreenshot
              file={HOW_IT_WORKS_FLOW_SHOT.file}
              alt={HOW_IT_WORKS_FLOW_SHOT.alt}
              caption={HOW_IT_WORKS_FLOW_SHOT.caption}
            />
          </div>
          <div className={page.after}>
            <PreservesStrip />
          </div>
        </PublicSection>
      </div>

      <PublicSection data-prepared-memory tint aria-labelledby="memory-title">
        <SectionHeading
          id="memory-title"
          split
          title="The memory is more than a list of search results."
          lede="Search hands back what was written and leaves you to work out which version holds. Timeline keeps the record of the work: what was decided, what changed afterwards and what is still open."
        />
        <MemoryVsSearch />
        <ul className={kit.points}>
          {MEMORY_PARTS.map((part) => (
            <li key={part.title}>
              <h3>{part.title}</h3>
              <p>{part.body}</p>
            </li>
          ))}
        </ul>
        <p className={page.note}>
          When you ask, retrieval selects the relevant records, events and document passages within
          your access. Accepted state, source claims and pending changes stay distinguishable. Your
          connected agent uses the same permitted memory. {PRODUCT_POSITIONING.difference} MCP
          access alone does not automatically inject context into every session.{' '}
          <Link href="/agents">How agents use Timeline</Link>
        </p>
      </PublicSection>

      <PublicSection data-how-it-works-evidence aria-labelledby="next-change-title">
        <SectionHeading
          id="next-change-title"
          split
          title="The next change belongs to the same story."
          lede="The revised mapping has arrived, but nobody has checked it. When Avery records the result, that evidence can update the work without erasing the original decision."
        />
        <ol className={page.pair}>
          <li className={page.pairSide} data-side="before">
            <div>
              <p className={page.label}>Before verification</p>
              <h3 className={page.pairTitle}>Mapping received. Check still open.</h3>
            </div>
            <RecordCard title="Confirm the field mapping" kind="Task" rows={BEFORE_ROWS} />
            <p className={page.pairBody}>
              Ask points to the revised mapping and the missing confirmation. The task still needs a
              follow-up.
            </p>
          </li>
          <li className={page.pairJoin} aria-hidden="true">
            <ArrowRight size={16} />
          </li>
          <li className={page.pairSide} data-side="after">
            <div>
              <p className={page.label}>When new evidence arrives</p>
              <h3 className={page.pairTitle}>Check the result. Keep the history.</h3>
            </div>
            <RecordCard title="Confirm the field mapping" kind="Task" rows={AFTER_ROWS} />
            <p className={page.pairBody}>
              Capture the result of the check, or the problem that remains. Review any proposed
              change that needs a decision, with its sources attached.
            </p>
          </li>
        </ol>
        <p className={page.figureCaption}>Illustrative example.</p>
        <p className={page.note}>
          Your connected agent can read the same permitted context and leave a progress note after
          its work. The next person starts from that record.
        </p>
        <ArrowLink href="/help/agents">Connect your agent</ArrowLink>
      </PublicSection>

      <PublicSection id="views" aria-labelledby="views-title">
        <SectionHeading
          id="views-title"
          split
          title="Choose how to explore the work."
          lede="Ask a question, read an update or open a view. Each one starts from the same shared work record."
        />
        <div className={page.groups}>
          {FEATURE_GROUPS.map((group) => (
            <div key={group.title} className={page.group}>
              <h3 className={page.groupTitle}>{group.title}</h3>
              <ul className={page.groupLinks}>
                {group.items.map((item) => (
                  <li key={item.title}>
                    <Link href={item.href} className={page.groupLink}>
                      <strong>{item.title}</strong>
                      <span>{item.body}</span>
                      <ArrowRight aria-hidden="true" size={16} />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </PublicSection>

      <PublicSection aria-labelledby="guides-title">
        <SectionHeading
          id="guides-title"
          split
          title="Start with a question your team already knows how to verify."
          lede="Follow a decision, catch up on the day, or give an agent the context to continue."
        />
        <ul className={kit.linkRows}>
          {EDITORIAL_GUIDES.filter((guide) => GUIDE_SLUGS.includes(guide.slug)).map((guide) => (
            <li key={guide.route}>
              <Link href={guide.route} className={kit.linkRow}>
                <h3 className={kit.linkRowTitle}>{guide.title}</h3>
                <p className={kit.linkRowBody}>{guide.summary}</p>
                <ArrowRight aria-hidden="true" size={18} />
              </Link>
            </li>
          ))}
        </ul>
        <div className={page.afterRows}>
          <ArrowLink href={featuredGuide.route}>Read the first walkthrough</ArrowLink>
        </div>
      </PublicSection>

      <PublicSection aria-labelledby="evidence-faq">
        <div className={page.split}>
          <div className={page.splitCopy}>
            <SectionHeading id="evidence-faq" title="When evidence changes" />
            <ArrowLink href="/help/capture">
              How answers handle newer and conflicting evidence
            </ArrowLink>
          </div>
          <div className={page.faq}>
            {EVIDENCE_FRESHNESS_FAQS.map((faq) => (
              <details key={faq.question}>
                <summary>
                  {faq.question}
                  <Plus aria-hidden="true" size={18} />
                </summary>
                <p>{faq.answer}</p>
              </details>
            ))}
          </div>
        </div>
      </PublicSection>

      <MarketingCtaBand
        title="Start with one channel."
        body="Use one piece of ongoing work, a relevant source, and a question whose answer you can check."
      />
    </main>
  );
}
