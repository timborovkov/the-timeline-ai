import {
  Building2,
  CheckSquare,
  ChevronDown,
  FileText,
  Folder,
  Globe,
  Handshake,
  Mail,
  ShieldCheck,
  UserRound,
  Video,
  Webhook,
} from 'lucide-react';
import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { LandingSkipLink } from '@/app/(landing)/_landing-skip-link';
import styles from '@/app/(landing)/home.module.css';
import { Logo } from '@/components/brand/logo';
import { GitHubSourceLink } from '@/components/github-source-link';
import { AgentSetupCard } from '@/components/marketing/agents/agent-setup-card';
import {
  CTA_MICROCOPY_LEAD,
  SEE_IT_FIRST_HREF,
  SEE_IT_FIRST_LABEL,
  START_FREE_LABEL,
} from '@/components/marketing/copy';
import { WORK_VIEWS } from '@/components/marketing/features-content';
import { CitedAnswer } from '@/components/marketing/home/cited-answer';
import {
  ContextRace,
  MemoryLoop,
  MemoryPoints,
  MemoryVsSearch,
} from '@/components/marketing/kit/explainers';
import kit from '@/components/marketing/kit/kit.module.css';
import { HomeMotion } from '@/components/marketing/home/home-motion';
import { HOME_PROOF_SHOTS } from '@/components/marketing/home/proof';
import { RolloutHistory } from '@/components/marketing/home/rollout-history';
import { RolloutReplay } from '@/components/marketing/home/rollout-replay';
import { TimelineFlowDiagram } from '@/components/marketing/home/timeline-flow-diagram';
import { CAPTURE_SURFACES } from '@/components/marketing/integrations/capture-surface-content';
import { CONNECTORS } from '@/components/marketing/integrations/connector-content';
import { WORKS_WITH_TOOLS } from '@/components/marketing/integrations/works-with-content';
import { MarketingProductScreenshot } from '@/components/marketing/product-screenshot';
import { PUBLIC_DEMO_STORY, rolloutSourceId } from '@/components/marketing/public-demo-story';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { TRUST_FLOW_CHIPS, TRUST_FLOW_STEPS } from '@/components/marketing/trust-flow-content';
import { USE_CASE_ROLES } from '@/components/marketing/use-cases/content';
import { ProviderLogo } from '@/components/provider-logo';
import { PublicAnalyticsChoice } from '@/components/public-analytics';
import { preloadPublicFonts } from '@/components/public-fonts';
import { PublicFooter } from '@/components/public-footer';
import { PublicHeader } from '@/components/public-header';
import { PublicSessionBranch } from '@/components/public-session-branch';
import publicSite from '@/components/public-site.module.css';
import { PRODUCT_POSITIONING, PUBLIC_SITE_NAME } from '@/lib/product-positioning';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';
import { buildPublicStructuredData, organizationNode } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import { DEFAULT_SUPPORT_EMAIL } from '@/lib/support-links';
import { cn } from '@/lib/utils';

const HOME_INTAKE_SURFACES = [
  ...CAPTURE_SURFACES.map((surface) => ({
    id: surface.id,
    name: surface.id === 'slack-chat' ? 'Slack' : surface.name,
    icon: surface.icon,
    logo:
      surface.icon === 'telegram' || surface.icon === 'slack'
        ? `/connectors/${surface.icon}.svg`
        : undefined,
    href: 'publicHref' in surface ? surface.publicHref : '/integrations#capture-surfaces',
  })),
  {
    id: 'documents',
    name: 'Documents',
    icon: 'file' as const,
    logo: undefined,
    href: '/help/documents',
  },
  ...[...CONNECTORS, ...WORKS_WITH_TOOLS]
    .filter((connector) => connector.slug !== 'slack')
    .map((connector) => ({
      id: connector.slug,
      name: connector.name,
      icon: 'file' as const,
      logo: connector.logo,
      href: `/integrations/${connector.slug}`,
    })),
];
const HOME_DOCUMENT = PUBLIC_DOCUMENT_REGISTRY.require('/');

export const metadata: Metadata = {
  ...metadataForPublicDocument(HOME_DOCUMENT),
  keywords: [
    'work record',
    'team daily log',
    'linked answers',
    'Slack and Telegram work record',
    'meeting transcript search',
    'project status AI',
  ],
};

const LOGIN_EVENTS = PUBLIC_DEMO_STORY.landing.events;

export default function LandingPage() {
  preloadPublicFonts();

  return (
    <div className={cn(publicSite.canvas, styles.page)} data-home-root>
      <StructuredData />
      <HomeMotion />
      <div className={styles.skipLayer}>
        <LandingSkipLink />
      </div>
      <div className={styles.progress} aria-hidden="true">
        <span />
      </div>
      <PublicHeader currentSection="product" />
      <PublicAnalyticsChoice />
      <main id="main" tabIndex={-1}>
        <ClaimScene />
        <LoopScene />
        <ExampleScene />
        <ComparisonScene />
        <BrainScene />
        <MemoryScene />
        <UseScene />
        <OrganisedScene />
        <AudienceScene />
        <UseCaseOverview />
        <CtaScene />
      </main>
      <PublicFooter currentSection="product" />
    </div>
  );
}

function StructuredData() {
  const siteUrl = getSiteUrl();
  const publicGraph = buildPublicStructuredData(HOME_DOCUMENT, siteUrl);
  const organization = {
    ...organizationNode(siteUrl),
    logo: new URL('/icon.svg', siteUrl).toString(),
    email: DEFAULT_SUPPORT_EMAIL,
  };
  const orgId = organization['@id'];
  const siteId = new URL('/#website', siteUrl).toString();
  const appId = new URL('/#software', siteUrl).toString();

  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      organization,
      {
        '@type': 'WebSite',
        '@id': siteId,
        url: siteUrl,
        name: PUBLIC_SITE_NAME,
        description: HOME_DOCUMENT.description,
        publisher: { '@id': orgId },
      },
      ...publicGraph['@graph'].map((node) => {
        if (node['@type'] === 'WebPage') {
          return { ...node, isPartOf: { '@id': siteId }, about: { '@id': appId } };
        }
        if (node['@type'] === 'SoftwareApplication') {
          return { ...node, '@id': appId, publisher: { '@id': orgId } };
        }
        return node;
      }),
    ],
  };

  return <StructuredDataScript data={graph} />;
}

function ClaimScene() {
  return (
    <section
      className={cn(styles.scene, styles.claimScene)}
      aria-labelledby="claim-title"
      data-scene="01-claim"
    >
      <div className={styles.heroOpening}>
        <div className={styles.heroCopy}>
          <p className={styles.heroCategory}>Your team moves faster than its ticket board.</p>
          <h1 id="claim-title" className={styles.heroTitle}>
            {PRODUCT_POSITIONING.headline}
          </h1>
          <p className={styles.heroIntro}>{PRODUCT_POSITIONING.hero}</p>
          <div className={styles.heroActions}>
            <PublicSessionBranch
              signedOut={
                <Link
                  href="/sign-up"
                  data-public-analytics-cta="start_free"
                  className={styles.primaryCta}
                >
                  {START_FREE_LABEL} <span aria-hidden>→</span>
                </Link>
              }
              signedIn={
                <Link
                  href="/app"
                  data-public-analytics-cta="open_dashboard"
                  className={styles.primaryCta}
                >
                  Go to dashboard <span aria-hidden>→</span>
                </Link>
              }
            />
            <Link href={SEE_IT_FIRST_HREF} className={styles.textLink}>
              {SEE_IT_FIRST_LABEL}
            </Link>
          </div>
          <AgentSetupCard variant="hero" className={styles.heroAgentPrompt} />
          {/* Each session state is a complete row; the shared slot keeps the taller one's height. */}
          <div className={styles.heroMetaSlot}>
            <PublicSessionBranch
              signedOut={
                <span className={styles.heroMeta}>
                  <p className={styles.ctaFinePrint}>
                    {CTA_MICROCOPY_LEAD}{' '}
                    <Link href="/pricing" className={styles.textLink}>
                      See pricing
                    </Link>
                  </p>
                  <GitHubSourceLink appearance="inline-icon" className={styles.heroGithubLink} />
                </span>
              }
              signedIn={
                <span className={styles.heroMeta}>
                  <GitHubSourceLink appearance="inline-icon" className={styles.heroGithubLink} />
                </span>
              }
            />
          </div>
        </div>

        <TimelineFlowDiagram variant="hero" />
      </div>
    </section>
  );
}

function UseCaseOverview() {
  return (
    <section
      className={styles.scene}
      aria-labelledby="use-case-overview-title"
      data-use-case-overview
    >
      <SceneHeading
        id="use-case-overview-title"
        title={<>See it for your role.</>}
        copy="Each role starts from its own version of one question: where does this actually stand?"
      />
      <ul className={kit.cards}>
        {USE_CASE_ROLES.map((useCase) => (
          <li key={useCase.route}>
            <Link href={useCase.route} className={kit.card}>
              <span className={kit.kicker}>{useCase.cardTitle}</span>
              <h3 className={kit.cardTitle}>{useCase.title}</h3>
              <p className={kit.cardBody}>{useCase.cardBody}</p>
              <span className={kit.cardMore}>
                See this role <span aria-hidden="true">→</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <p className={styles.comparisonNote}>
        <Link href="/use-cases" className={styles.textLink}>
          See every use case
        </Link>
      </p>
    </section>
  );
}

const MAINTAINED_MEMORY = [
  {
    title: 'Maintained as work arrives',
    items: [
      'Project, task and decision records, with their relationships',
      'Change history, attribution and links to the supporting sources',
      'Background summaries of current state, open questions and conflicts',
    ],
  },
  {
    title: 'Selected when someone asks',
    items: [
      'The records relevant to the question or task',
      'The events and document passages that support them',
      'Only what that person or agent is allowed to see',
    ],
  },
] as const;

function MemoryScene() {
  return (
    <section
      id="sources"
      className={styles.scene}
      aria-labelledby="memory-title"
      data-scene="06-sources"
    >
      <SceneHeading
        id="memory-title"
        title={<>Built from work already happening.</>}
        copy="Nothing to migrate and no new habit to learn. Choose the channels and tools to connect; notes and agent handoffs add to the same memory."
      />
      <ul className={styles.intakeRow} aria-label="Ways to send work to Timeline">
        {HOME_INTAKE_SURFACES.map((surface) => (
          <li key={surface.id}>
            <Link href={surface.href}>
              <HomeCaptureSurfaceIcon icon={surface.icon} logo={surface.logo} />
              <span>{surface.name}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className={styles.memoryGrid}>
        {MAINTAINED_MEMORY.map((column) => (
          <div key={column.title}>
            <h3>{column.title}</h3>
            <ul>
              {column.items.map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className={styles.memoryNote}>
        Accepted state, pending changes and claims made in a source stay distinct, so a proposal is
        never presented as a decision.
      </p>
    </section>
  );
}

function HomeCaptureSurfaceIcon({
  icon,
  logo,
}: {
  icon: (typeof HOME_INTAKE_SURFACES)[number]['icon'];
  logo?: string;
}) {
  if (logo) {
    return (
      <span className={cn(styles.captureSurfaceIcon, styles.captureSurfaceIconBrand)}>
        <Image src={logo} alt="" width={18} height={18} />
      </span>
    );
  }
  const Icon =
    icon === 'mail'
      ? Mail
      : icon === 'video'
        ? Video
        : icon === 'globe'
          ? Globe
          : icon === 'file'
            ? FileText
            : Webhook;
  return (
    <span className={styles.captureSurfaceIcon}>
      <Icon aria-hidden="true" size={16} strokeWidth={1.6} />
    </span>
  );
}

function ExampleScene() {
  return (
    <section
      id="example"
      className={styles.scene}
      aria-labelledby="example-title"
      data-scene="03-example"
    >
      <div className={styles.timelineOpening}>
        <SceneHeading
          id="example-title"
          title={<>“Where does the pilot stand, and what still needs to happen?”</>}
          copy="The answer is spread across a customer call, a Slack thread and an email. Timeline follows them as they happen, so the decision, later changes and the open check are ready when someone asks."
        />
        <RolloutHistory />
      </div>
      <RolloutReplay>
        <div className={styles.timelineStage} data-home-panel-motion>
          <div className={styles.timelineHeader}>
            <span>Pilot · Illustrative example</span>
            <span>{LOGIN_EVENTS.length} sources</span>
          </div>
          <ol className={styles.timelineList}>
            {LOGIN_EVENTS.map((event, index) => (
              <li
                key={event.id}
                id={rolloutSourceId(event.id)}
                data-rollout-event={index}
                tabIndex={-1}
              >
                <time dateTime={event.dateTime}>
                  <span>{event.day.slice(0, 3)}</span>
                  {event.time}
                </time>
                <div className={styles.timelineNode} aria-hidden="true">
                  <span />
                </div>
                <article>
                  <div>
                    <span className={styles.sourceId}>[{event.id}]</span>
                    <span className={styles.sourceName}>{event.source}</span>
                  </div>
                  <h3>{event.title}</h3>
                  <p>{event.detail}</p>
                </article>
              </li>
            ))}
          </ol>
        </div>
        <div id="answer" className={styles.exampleAnswer}>
          <CitedAnswer />
        </div>
      </RolloutReplay>
    </section>
  );
}

function LoopScene() {
  return (
    <section id="how" className={styles.scene} aria-labelledby="loop-title" data-scene="02-loop">
      <SceneHeading
        id="loop-title"
        title={<>It keeps track, so nobody has to write it up.</>}
        copy="There is no new place to post updates. Timeline reads the work where it already happens and keeps one record of where things stand."
      />
      <MemoryLoop />
    </section>
  );
}

function ComparisonScene() {
  return (
    <section
      id="connectors"
      className={styles.scene}
      aria-labelledby="comparison-title"
      data-scene="04-connectors"
    >
      <SceneHeading
        id="comparison-title"
        title={<>Why not just connect Claude to Slack and GitHub?</>}
        copy="You can, and it will answer. Connectors give your agent sources to investigate. Timeline maintains the decisions, progress and history it can reuse. Reading a source is cheap; finding the right ones and reconciling what changed is the work that delays the task."
      />
      <ContextRace />
      <p className={styles.comparisonNote}>
        The same goes for people: instead of asking around three tools, ask Timeline. The difference
        is whether each session reconstructs the background or reuses it.{' '}
        <Link href="/agents" className={styles.textLink}>
          Connect your agent
        </Link>
      </p>
    </section>
  );
}

function BrainScene() {
  return (
    <section
      id="memory"
      className={styles.scene}
      aria-labelledby="brain-title"
      data-scene="05-memory"
    >
      <SceneHeading
        id="brain-title"
        title={<>Isn’t this just another company brain?</>}
        copy="A company brain built on search indexes what your company has written and hands back the closest matches. Timeline is built for work that is still moving: it keeps what was decided, what changed afterwards and what is still open."
      />
      <MemoryVsSearch />
      <MemoryPoints />
      <p className={styles.comparisonNote}>
        <Link href="/guides/what-is-a-company-brain" className={styles.textLink}>
          What a company brain is
        </Link>{' '}
        ·{' '}
        <Link href="/compare" className={styles.textLink}>
          How Timeline compares
        </Link>
      </p>
    </section>
  );
}

const USE_ACTIONS = [
  {
    title: 'Understand why the plan changed',
    body: 'Follow a decision through the discussions, meetings and code activity that came after it, in order.',
  },
  {
    title: 'Check a decision’s sources',
    body: 'Answers cite the messages, transcripts and changes behind them. Open one to see what it actually says.',
  },
  {
    title: 'Get background for the next task',
    body: 'Before you start, ask for the decisions, owners and open work around it, yourself or through a connected agent.',
  },
] as const;

function UseScene() {
  return (
    <section id="use" className={styles.scene} aria-labelledby="use-title" data-scene="07-use">
      <SceneHeading
        id="use-title"
        title={<>Start the next task with the background in hand.</>}
        copy="People ask in Timeline, Slack or Telegram. Agents retrieve the same memory over MCP."
      />
      <ul className={styles.useActions}>
        {USE_ACTIONS.map((action) => (
          <li key={action.title}>
            <h3>{action.title}</h3>
            <p>{action.body}</p>
          </li>
        ))}
      </ul>
      <ProductShowcase />
      <AgentRequests />
    </section>
  );
}

const AGENT_REQUESTS = [
  {
    prompt: 'Draft a reminder for the webinar team.',
    reply:
      'Avery, could you send your quote for the deck? We also need a cropped customer screenshot with the names changed.',
    sources: [
      {
        logo: 'monday',
        label: 'Monday.com · Launch board',
        detail: 'Webinar blocked on Avery’s quote',
      },
      {
        logo: 'telegram',
        label: 'Telegram · Team chat',
        detail: 'Crop the screenshot and change the names',
      },
    ],
  },
  {
    prompt: 'Help me prep for Maya’s final design interview.',
    reply:
      'Sam is covering design craft. Ask Maya to walk through a product decision and explain why she made it.',
    sources: [
      {
        logo: 'google-meet',
        label: 'Meet · First interview',
        detail: 'Maya flagged a gap in how she tells the story of her work',
      },
      { logo: 'slack', label: 'Slack · #hiring', detail: 'Sam is running the craft interview' },
    ],
  },
];

function AgentRequests() {
  return (
    <section className={styles.agentBlock} aria-labelledby="agent-title">
      <div className={styles.agentLayout}>
        <div className={styles.agentIntro}>
          <h3 id="agent-title">Skip the recap in your next chat.</h3>
          <p>
            Ask a connected agent for help and it can retrieve the decisions and open work behind
            the request, with the meetings, threads and boards they came from.
          </p>
          <Link href="/agents" className={styles.textLink}>
            Connect your agent
          </Link>
        </div>
        <div className={styles.agentRequests}>
          {AGENT_REQUESTS.map((request, index) => (
            <details key={request.prompt} name="agent-request" open={index === 0}>
              <summary>
                <ProviderLogo src="/connectors/claude.svg" title="Claude" />
                <span>{request.prompt}</span>
                <ChevronDown aria-hidden="true" size={18} />
              </summary>
              <div className={styles.agentResponse}>
                <div className={styles.agentReply}>
                  <div>
                    <Logo ariaHidden className="size-5" />
                    Claude with Timeline
                  </div>
                  <p>{request.reply}</p>
                </div>
                <ul aria-label="Sources behind this response" className={styles.agentSources}>
                  {request.sources.map((source) => (
                    <li key={source.logo}>
                      <div>
                        <ProviderLogo src={`/connectors/${source.logo}.svg`} size="xs" />
                        {source.label}
                      </div>
                      <p>{source.detail}</p>
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function OrganisedScene() {
  return (
    <section className={styles.scene} aria-labelledby="organised-title" data-scene="08-organised">
      <SceneHeading
        id="organised-title"
        title={<>Organise the memory around your work.</>}
        copy="Projects, tasks, people and boards are ways to use the same memory. Each stays connected to the activity behind it."
      />
      <div className={styles.recordShowcase} aria-label="Connected work records">
        <div className={styles.recordFlow} aria-label="Illustrative task update">
          <strong>Validate backfill</strong>
          <span>Slack decision · Unassigned</span>
          <span>Meeting note · Priya · Planned Friday</span>
          <span>Linked PR merged · Validation open</span>
        </div>
        <ul className={styles.recordGrid}>
          {[
            {
              type: 'Tasks',
              icon: CheckSquare,
              description: 'What needs doing, who owns it and when it’s due.',
              links: ['Owner → Person', 'Work → Project'],
            },
            {
              type: 'People',
              icon: UserRound,
              description: 'The people involved, with their conversations and commitments.',
              links: ['Works with → Company', 'Owns → Tasks'],
            },
            {
              type: 'Projects',
              icon: Folder,
              description: 'The work in progress, its decisions, blockers and next steps.',
              links: ['Includes → Tasks', 'Involves → People'],
            },
            {
              type: 'Companies',
              icon: Building2,
              description:
                'The relationship in one place, from first conversation to ongoing work.',
              links: ['Contacts → People', 'Work → Projects'],
            },
            {
              type: 'Deals',
              icon: Handshake,
              description: 'The opportunity, its stage and the next follow-up.',
              links: ['Customer → Company', 'Follow-up → Task'],
            },
          ].map(({ type, icon: Icon, description, links }) => (
            <li key={type} className={styles.recordCard}>
              <Icon size={24} aria-hidden="true" />
              <h3>{type}</h3>
              <p>{description}</p>
              <ul aria-label={`${type} relationships`}>
                {links.map((link) => (
                  <li key={link}>{link}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
      <div className={styles.audienceRail}>
        {WORK_VIEWS.map((view) => (
          <Link key={view.href} href={view.href}>
            <h3>{view.title}</h3>
            <p>{view.body}</p>
            <span aria-hidden="true">→</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function AudienceScene() {
  return (
    <section
      id="trust"
      className={styles.scene}
      aria-labelledby="trust-title"
      data-scene="09-trust"
    >
      <SceneHeading
        id="trust-title"
        title={<>Every answer carries its evidence chain.</>}
        copy="Access is checked when a source is retrieved, so an answer only uses evidence you can see. Eligible routine changes follow your workspace policy and show in the record’s history. Changes that need a decision wait in Approvals."
      />
      <div className={styles.chain}>
        <ol className={styles.chainSteps}>
          {TRUST_FLOW_STEPS.map((step, index) => {
            const Icon = [Mail, FileText, ShieldCheck, CheckSquare][index] ?? FileText;
            return (
              <li key={step.index}>
                <span className={styles.chainIcon}>
                  <Icon size={18} aria-hidden="true" />
                </span>
                <strong>{step.title}</strong>
                <small>{step.detail}</small>
              </li>
            );
          })}
        </ol>
        <ul className={styles.chainChips} aria-label="Timeline evidence safeguards">
          {TRUST_FLOW_CHIPS.map((chip) => (
            <li key={chip}>{chip}</li>
          ))}
        </ul>
      </div>
      <p className={styles.comparisonNote}>
        Hosted by us, self-hosted from the source-available GitHub repo, or a managed on-premise
        deployment we run for you. See{' '}
        <Link href="/trust#deployment" className={styles.textLink}>
          deployment options
        </Link>{' '}
        or{' '}
        <Link href="/trust" className={styles.textLink}>
          explore trust &amp; security
        </Link>
        .
      </p>
    </section>
  );
}

function CtaScene() {
  return (
    <section
      className={cn(styles.scene, styles.ctaScene)}
      aria-labelledby="cta-title"
      data-scene="10-start"
    >
      <div className={styles.ctaInner}>
        <div className={styles.ctaCopy}>
          <h2 id="cta-title">Start with a decision your team keeps explaining.</h2>
          <p>Connect a source and ask about the work happening there.</p>
        </div>
        <div className={styles.ctaActions}>
          <PublicSessionBranch
            signedOut={
              <Link
                href="/sign-up"
                data-public-analytics-cta="start_free"
                className={styles.primaryCta}
              >
                {START_FREE_LABEL} <span aria-hidden>→</span>
              </Link>
            }
            signedIn={
              <Link
                href="/app"
                data-public-analytics-cta="open_dashboard"
                className={styles.primaryCta}
              >
                Open your Timeline <span aria-hidden>→</span>
              </Link>
            }
          />
          <PublicSessionBranch
            signedOut={
              <>
                <p className={styles.ctaFinePrint}>
                  {CTA_MICROCOPY_LEAD}{' '}
                  <Link href="/pricing" className={styles.textLink}>
                    See pricing
                  </Link>
                </p>
                <span className={styles.ctaSignIn}>
                  Already have a Timeline? <Link href="/sign-in">Sign in</Link>
                </span>
              </>
            }
            signedIn={null}
          />
        </div>
      </div>
    </section>
  );
}

function ProductShowcase() {
  return (
    <fieldset className={styles.showcase}>
      <legend className={styles.showcaseLegend}>See it in the product</legend>
      <div className={styles.showcaseTabs}>
        {HOME_PROOF_SHOTS.map((shot, index) => (
          <label key={shot.file}>
            <input
              type="radio"
              name="home-product-view"
              value={shot.file}
              defaultChecked={index === 0}
            />
            <span>{shot.kicker}</span>
          </label>
        ))}
      </div>
      <div className={styles.showcasePanels}>
        {HOME_PROOF_SHOTS.map((shot) => (
          <div key={shot.file} className={styles.showcasePanel} data-home-proof={shot.file}>
            <div className={styles.proofCopy}>
              <p className={styles.showcaseLabel}>{shot.kicker}</p>
              <h3 className={styles.proofCaption}>{shot.caption}</h3>
              <div className={styles.proofBody}>
                {shot.body.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </div>
            </div>
            <div className={styles.proofMedia}>
              <MarketingProductScreenshot
                file={shot.file}
                alt={shot.alt}
                caption={shot.caption}
                chrome="media"
                sizes="(min-width: 1280px) 800px, (min-width: 960px) 62vw, calc(100vw - 3rem)"
              />
            </div>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

function SceneHeading({ id, title, copy }: { id: string; title: ReactNode; copy: string }) {
  return (
    <header className={styles.sceneHeading}>
      <div>
        <h2 id={id}>{title}</h2>
        <p>{copy}</p>
      </div>
    </header>
  );
}
