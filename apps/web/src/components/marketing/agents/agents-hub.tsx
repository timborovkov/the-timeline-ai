import { ArrowDown } from 'lucide-react';

import { AgentLoopDiagram } from '@/components/marketing/agents/agent-loop-diagram';
import { AgentSetupCard } from '@/components/marketing/agents/agent-setup-card';
import styles from '@/components/marketing/agents/agents-hub.module.css';
import { AGENTS_HUB } from '@/components/marketing/agents/content';
import { AGENTS_HUB_DOCUMENT } from '@/components/marketing/agents/public-documents';
import { ClaudeMcpExample } from '@/components/marketing/claude-mcp-example';
import { ContextRace } from '@/components/marketing/kit/explainers';
import kit from '@/components/marketing/kit/kit.module.css';
import {
  ArrowLink,
  PageHero,
  PublicSection,
  SectionHeading,
} from '@/components/marketing/kit/page-hero';
import page from '@/components/marketing/product-pages.module.css';
import { MarketingCtaBand, StartFreeLink } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { PRODUCT_POSITIONING } from '@/lib/product-positioning';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import { cn } from '@/lib/utils';

export function AgentsHubPage() {
  return (
    <main id="main" tabIndex={-1} data-agents-hub className={styles.page}>
      <StructuredDataScript data={buildPublicStructuredData(AGENTS_HUB_DOCUMENT, getSiteUrl())} />
      <PageHero
        kicker={AGENTS_HUB.kicker}
        title={AGENTS_HUB.title}
        lede={AGENTS_HUB.summary}
        actions={
          <>
            <StartFreeLink className={kit.button} />
            <a href="#agent-access" className={kit.textLink}>
              Get the setup command
              <ArrowDown aria-hidden="true" size={16} />
            </a>
          </>
        }
        visual={<AgentLoopDiagram />}
      />

      <PublicSection aria-labelledby="agent-why-title">
        <SectionHeading
          id="agent-why-title"
          split
          title={AGENTS_HUB.why.title}
          lede={`${AGENTS_HUB.why.lead} ${PRODUCT_POSITIONING.difference}`}
        />
        <ContextRace />
        <ul className={kit.points}>
          {AGENTS_HUB.why.points.map((point) => (
            <li key={point.title}>
              <h3>{point.title}</h3>
              <p>{point.body}</p>
            </li>
          ))}
        </ul>
      </PublicSection>

      <PublicSection tint aria-labelledby="agent-proof-title">
        <div className={page.split}>
          <div className={page.splitCopy}>
            <SectionHeading id="agent-proof-title" title={AGENTS_HUB.proof.title} />
            {AGENTS_HUB.proof.body.map((paragraph) => (
              <p key={paragraph} className={page.prose}>
                {paragraph}
              </p>
            ))}
          </div>
          <div>
            <ClaudeMcpExample />
            <p className={page.figureCaption}>Acme rollout · Illustrative example</p>
          </div>
        </div>
      </PublicSection>

      <PublicSection aria-labelledby="report-in-title">
        <div className={cn(page.split, page.splitEven)}>
          <div className={page.splitCopy}>
            <SectionHeading id="report-in-title" title={AGENTS_HUB.reportIn.title} />
            <p className={page.prose}>{AGENTS_HUB.reportIn.body}</p>
            <p className={page.prose}>{AGENTS_HUB.reportIn.when}</p>
          </div>
          <aside className={styles.note} aria-label={AGENTS_HUB.example.label}>
            <h3 className={styles.noteTitle}>{AGENTS_HUB.example.title}</h3>
            <div className={styles.noteFlow}>
              <p className={page.label}>The agent’s note</p>
              <blockquote className={styles.noteQuote}>
                “The new importer passed the smoke check. Priya’s backfill validation is still
                open.”
              </blockquote>
              <p className={styles.noteArrow} aria-hidden="true">
                <ArrowDown size={16} />
              </p>
              <div className={kit.record}>
                <div className={kit.recordHead}>
                  <span>Backfill validation</span>
                  <span>Task</span>
                </div>
                <dl className={kit.recordRows}>
                  {AGENTS_HUB.example.rows.map((row) => (
                    <div key={row.label}>
                      <dt>
                        <span className={kit.stateDot} data-state={row.state} aria-hidden="true" />
                        {row.label}
                      </dt>
                      <dd>{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </div>
            <p className={styles.noteBody}>{AGENTS_HUB.example.body}</p>
            <p className={styles.noteBoundary}>{AGENTS_HUB.example.boundary}</p>
          </aside>
        </div>
      </PublicSection>

      <PublicSection id="agent-access" tint aria-labelledby="read-out-title">
        <div className={cn(page.split, page.splitEven)}>
          <div className={page.splitCopy}>
            <SectionHeading id="read-out-title" title={AGENTS_HUB.readOut.title} />
            <div data-agent-setup-prerequisites>
              <h3 className={styles.prerequisiteTitle}>{AGENTS_HUB.setupPrerequisite.title}</h3>
              <p className={page.prose}>{AGENTS_HUB.setupPrerequisite.body}</p>
            </div>
          </div>
          <div className={styles.setup}>
            <AgentSetupCard variant="compact" />
            <ol className={styles.setupSteps} aria-label="What happens after you paste the command">
              {AGENTS_HUB.setupSteps.map((step, index) => (
                <li key={step}>
                  <span aria-hidden="true">{index + 1}</span>
                  {step}
                </li>
              ))}
            </ol>
            <ArrowLink href={AGENTS_HUB.installGuide.href}>
              {AGENTS_HUB.installGuide.label}
            </ArrowLink>
          </div>
        </div>
      </PublicSection>

      <MarketingCtaBand title={AGENTS_HUB.cta.title} body={AGENTS_HUB.cta.body} />
    </main>
  );
}
