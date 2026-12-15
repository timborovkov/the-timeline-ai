import { ArrowDown, ArrowRight, Bot, Globe, Mail, Video, Webhook } from 'lucide-react';
import Link from 'next/link';

import {
  INTEGRATION_CONNECTION_DETAILS,
  INTEGRATION_CONNECTION_MODES,
  MEETING_CAPTURE_FAQ,
} from '@/components/marketing/integrations/capability-answers';
import {
  CAPTURE_SURFACES,
  type CaptureSurfaceContent,
} from '@/components/marketing/integrations/capture-surface-content';
import { CONNECTORS } from '@/components/marketing/integrations/connector-content';
import { directoryStructuredData } from '@/components/marketing/integrations/connector-structured-data';
import styles from '@/components/marketing/integrations/integration-directory.module.css';
import {
  WORKS_WITH_TOOLS,
  type WorksWithTool,
} from '@/components/marketing/integrations/works-with-content';
import kit from '@/components/marketing/kit/kit.module.css';
import { PageHero, PublicSection, SectionHeading } from '@/components/marketing/kit/page-hero';
import { StepLoop } from '@/components/marketing/kit/step-loop';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { ProviderLogo } from '@/components/provider-logo';
import { PublicSessionBranch } from '@/components/public-session-branch';
import { PublicShell } from '@/components/public-shell';
import { cn } from '@/lib/utils';

const CONNECTOR_SUMMARIES: Record<string, string> = {
  slack: 'Selected channel messages, threads and file-share metadata.',
  hubspot: 'Deals, associated companies, and stage changes from selected pipelines.',
  github: 'Issues, pull requests, reviews, releases and commits.',
  linear: 'Import issues from a Linear team and sync their task statuses.',
  'google-drive': 'Selected documents and their context, with supported file text.',
  monday: 'Boards, items and updates connected to the surrounding work.',
  sentry: 'Issues, alerts and releases alongside the code and discussion.',
};

const CAPTURE_ORDER = ['telegram', 'slack-chat', 'email', 'meetings', 'webhooks', 'websites'];
const surfaces = [...CAPTURE_SURFACES].sort(
  (a, b) => CAPTURE_ORDER.indexOf(a.id) - CAPTURE_ORDER.indexOf(b.id),
);

const CAPTURE_LOGOS = ['telegram', 'slack', 'email', 'google-meet', 'zoom'] as const;
const NATIVE_LOGOS = ['github', 'linear', 'notion', 'google-drive', 'hubspot', 'granola'] as const;

// The Acme rollout, as the connector pages tell it.
const FLOW_SOURCES = [
  { logo: 'slack', label: '#acme-rollout', text: 'Staged launch proposed' },
  { logo: 'github', label: 'PR #482', text: 'New importer approved' },
  { logo: 'linear', label: 'ENG-241', text: 'Backfill validation raised to urgent' },
] as const;

const FLOW_RECORD = [
  { state: 'accepted', label: 'Decided', value: 'Staged launch for the beta cohort', cite: '01' },
  { state: 'accepted', label: 'Progress', value: 'New importer approved in review', cite: '02' },
  { state: 'open', label: 'Still open', value: 'Backfill validation before launch', cite: '03' },
] as const;

export function IntegrationDirectory() {
  return (
    <PublicShell width="wide" footerLabel="The Timeline integrations" currentSection="integrations">
      <StructuredDataScript data={directoryStructuredData()} />
      <main id="main" tabIndex={-1} className={styles.directory}>
        <PageHero
          kicker="Integrations"
          title="Your team’s tools. Shared work memory."
          lede="Connect the channels and tools you want included. Supported activity arrives automatically within each connection’s scope. Add a note or document whenever it helps."
          actions={
            <>
              <PublicSessionBranch
                signedOut={
                  <Link href="/sign-up" className={kit.button}>
                    Start free
                    <ArrowRight aria-hidden="true" size={16} />
                  </Link>
                }
                signedIn={
                  <Link href="/app/connections" className={kit.button}>
                    Open connections
                    <ArrowRight aria-hidden="true" size={16} />
                  </Link>
                }
              />
              <Link href="/help/contact" className={kit.textLink}>
                Request an integration <ArrowRight aria-hidden="true" size={16} />
              </Link>
            </>
          }
          visual={<SourcesToRecord />}
        />

        <MarketingContainer>
          <nav className={styles.choices} aria-label="Integration categories">
            <a href="#capture-surfaces" className={cn(kit.card, styles.choice)}>
              <LogoRow logos={CAPTURE_LOGOS} />
              <strong>Send work in</strong>
              <span>Messages, files, calls and websites you choose to capture.</span>
              <ArrowDown aria-hidden="true" size={18} />
            </a>
            <a href="#native" className={cn(kit.card, styles.choice)}>
              <LogoRow logos={NATIVE_LOGOS} />
              <strong>Sync selected history</strong>
              <span>Native integrations, with source records kept together.</span>
              <ArrowDown aria-hidden="true" size={18} />
            </a>
          </nav>
        </MarketingContainer>

        <PublicSection aria-labelledby="capture-surfaces">
          <SectionHeading
            id="capture-surfaces"
            kicker="Capture"
            title="Capture work from conversations and files."
            lede="Linked Telegram groups and configured Slack channels capture subsequent activity within their scope. Direct-chat notes, uploaded files and meeting capture are optional."
            split
          />
          <div className={styles.grid}>
            {surfaces.map((surface) => (
              <CaptureSurfaceCard key={surface.id} surface={surface} />
            ))}
          </div>
        </PublicSection>

        <PublicSection aria-labelledby="native" tint>
          <SectionHeading
            id="native"
            kicker="Native sync"
            title="Bring selected tool history into Timeline."
            lede="Connect your tools, choose the sources to share, and have a team admin activate them."
            split
          />
          <div className={styles.grid}>
            {CONNECTORS.map((connector) => (
              <ProviderCard
                key={connector.slug}
                href={`/integrations/${connector.slug}`}
                logo={connector.logo}
                name={connector.name === 'Slack' ? 'Slack history' : connector.name}
                summary={CONNECTOR_SUMMARIES[connector.slug] ?? ''}
                status="Native sync"
              />
            ))}
            {WORKS_WITH_TOOLS.map((tool) => (
              <ToolCard key={tool.slug} tool={tool} />
            ))}
          </div>
        </PublicSection>

        <ConnectionCapabilities />

        <PublicSection>
          <div className={styles.asides}>
            <section className={cn(kit.panel, styles.aside)} aria-labelledby="meeting-capture">
              <span className={kit.cardIcon} aria-hidden="true">
                <Video size={18} />
              </span>
              <h2 id="meeting-capture">{MEETING_CAPTURE_FAQ.question}</h2>
              <p>{MEETING_CAPTURE_FAQ.answer}</p>
              <Link href="/help/contact" className={kit.textLink}>
                Request an integration
              </Link>
            </section>
            <section className={cn(kit.panel, styles.aside)} aria-labelledby="agent-access">
              <span className={kit.cardIcon} aria-hidden="true">
                <Bot size={18} />
              </span>
              <h2 id="agent-access">Connecting an AI agent?</h2>
              <p>
                To let an external AI agent read or contribute to your workspace, see{' '}
                <Link href="/agents" className={styles.inlineLink}>
                  For AI agents
                </Link>
                .
              </p>
            </section>
          </div>
        </PublicSection>

        <MarketingCtaBand
          title="Start with the sources you already use."
          body="Connect one channel or tool, then ask where the work stands."
        />
      </main>
    </PublicShell>
  );
}

function LogoRow({ logos }: { logos: readonly string[] }) {
  return (
    <span className={styles.logoRow} aria-hidden="true">
      {logos.map((logo) => (
        <ProviderLogo key={logo} src={`/connectors/${logo}.svg`} size="sm" />
      ))}
    </span>
  );
}

/** Three example sources arriving in one record. */
function SourcesToRecord() {
  return (
    <figure
      className={kit.figure}
      aria-label="Activity from connected tools arriving in one record"
    >
      <StepLoop steps={4} interval={1400} hold={3600} caption="Illustrative example.">
        <div className={cn(kit.panel, kit.panelRaised, styles.flow)}>
          <p className={styles.flowLabel}>From the tools you connect</p>
          <ul className={kit.sourceStack} aria-label="Example activity from connected tools">
            {FLOW_SOURCES.map((source, index) => (
              <li key={source.label} data-at={index + 1}>
                <ProviderLogo src={`/connectors/${source.logo}.svg`} size="xs" />
                <span className={kit.mono}>{source.label}</span>
                <span>{source.text}</span>
              </li>
            ))}
          </ul>
          <span className={styles.flowJoin} aria-hidden="true">
            <ArrowDown size={14} />
          </span>
          <p className={styles.flowLabel}>Into one record, sources attached</p>
          <div className={kit.record} data-at={4}>
            <div className={kit.recordHead}>
              <span>Acme rollout</span>
              <span>Record</span>
            </div>
            <dl className={kit.recordRows}>
              {FLOW_RECORD.map((row) => (
                <div key={row.label}>
                  <dt>
                    <span className={kit.stateDot} data-state={row.state} aria-hidden="true" />
                    {row.label}
                  </dt>
                  <dd>
                    {row.value}
                    <span className={kit.cite} aria-label={`Source ${Number(row.cite)}`}>
                      [{row.cite}]
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </StepLoop>
    </figure>
  );
}

function ConnectionCapabilities() {
  return (
    <section className={cn(kit.section, kit.sectionRule)} aria-labelledby="capabilities">
      <MarketingContainer className={kit.reveal}>
        <div className={kit.sectionHeading}>
          <h2 id="capabilities" className={kit.sectionTitle}>
            What each connection can do
          </h2>
        </div>
        <ul className={styles.connectionModes}>
          {INTEGRATION_CONNECTION_MODES.map(({ title, body, links }) => (
            <li key={title} className={kit.panel}>
              <h3>{title}</h3>
              <p>{body}</p>
              <CapabilityLinks links={links} />
            </li>
          ))}
        </ul>
        <dl className={styles.connectionDetails}>
          {INTEGRATION_CONNECTION_DETAILS.map(({ title, body, links }) => (
            <div key={title}>
              <dt>{title}</dt>
              <dd>
                <p>{body}</p>
                <CapabilityLinks links={links} />
              </dd>
            </div>
          ))}
        </dl>
      </MarketingContainer>
    </section>
  );
}

function CapabilityLinks({ links }: { links: readonly { label: string; href: string }[] }) {
  return (
    <ul className={styles.capabilityLinks}>
      {links.map(({ href, label }) => (
        <li key={href}>
          <Link href={href}>{label}</Link>
        </li>
      ))}
    </ul>
  );
}

function ProviderCard({
  href,
  logo,
  name,
  summary,
  status,
}: {
  href: string;
  logo: string;
  name: string;
  summary: string;
  status: string;
}) {
  return (
    <Link href={href} className={cn(kit.card, styles.providerCard)}>
      <ProviderLogo src={logo} size="md" />
      <div>
        <h3>{name}</h3>
        <p>{summary}</p>
      </div>
      <span className={kit.cardMore}>
        {status}
        <ArrowRight aria-hidden="true" size={16} />
      </span>
    </Link>
  );
}

function ToolCard({ tool }: { tool: WorksWithTool }) {
  return (
    <ProviderCard
      href={tool.route}
      logo={tool.logo}
      name={tool.name}
      summary={tool.summary}
      status={tool.statusLabel}
    />
  );
}

function CaptureSurfaceCard({ surface }: { surface: CaptureSurfaceContent }) {
  return (
    <article className={cn(kit.card, styles.captureCard)}>
      <CaptureSurfaceIcon surface={surface} />
      <div>
        <h3>{surface.name}</h3>
        <p>{surface.summary}</p>
        <details className={styles.captureDetails}>
          <summary>Capture details and limits</summary>
          <p>{surface.category}</p>
          <dl>
            <dt>Timeline captures</dt>
            <dd>{surface.captured}</dd>
            <dt>What to know</dt>
            <dd>{surface.boundary}</dd>
          </dl>
        </details>
      </div>
      <PublicSessionBranch
        signedOut={
          <Link className={kit.cardMore} href={surface.publicHref ?? '/sign-up'}>
            {`Start with ${surface.name}`}
            <ArrowRight aria-hidden="true" size={16} />
          </Link>
        }
        signedIn={
          <Link className={kit.cardMore} href={surface.setupHref}>
            {surface.setupLabel}
            <ArrowRight aria-hidden="true" size={16} />
          </Link>
        }
      />
    </article>
  );
}

function CaptureSurfaceIcon({ surface }: { surface: CaptureSurfaceContent }) {
  if (surface.icon === 'telegram' || surface.icon === 'slack') {
    return <ProviderLogo src={`/connectors/${surface.icon}.svg`} size="md" />;
  }

  const Icon =
    surface.icon === 'globe'
      ? Globe
      : surface.icon === 'mail'
        ? Mail
        : surface.icon === 'video'
          ? Video
          : Webhook;
  return (
    <span className={styles.iconTile} aria-hidden="true">
      <Icon size={24} strokeWidth={1.5} />
    </span>
  );
}
