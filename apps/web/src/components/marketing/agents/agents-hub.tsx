import Link from 'next/link';

import { AgentLoopDiagram } from '@/components/marketing/agents/agent-loop-diagram';
import { AgentSetupCard } from '@/components/marketing/agents/agent-setup-card';
import styles from '@/components/marketing/agents/agents-hub.module.css';
import { AGENTS_HUB } from '@/components/marketing/agents/content';
import { AGENTS_HUB_DOCUMENT } from '@/components/marketing/agents/public-documents';
import { ClaudeMcpExample } from '@/components/marketing/claude-mcp-example';
import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { PRODUCT_POSITIONING } from '@/lib/product-positioning';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';

export function AgentsHubPage() {
  return (
    <main id="main" tabIndex={-1} data-agents-hub className={styles.page}>
      <EditorialStructuredData
        data={buildPublicStructuredData(AGENTS_HUB_DOCUMENT, getSiteUrl())}
      />
      <MarketingContainer>
        <header className={styles.hero}>
          <div>
            <h1>{AGENTS_HUB.title}</h1>
            <p className={styles.summary}>{AGENTS_HUB.summary}</p>
            <p>{PRODUCT_POSITIONING.difference}</p>
            <a href="#agent-access" className={styles.textLink}>
              How access works
            </a>
          </div>
          <AgentLoopDiagram />
        </header>

        <section className={styles.proof} aria-labelledby="agent-proof-title">
          <div>
            <h2 id="agent-proof-title">Start from the decision and its history.</h2>
            <p>
              Timeline maintains connected projects, tasks and decisions, source-linked history and
              background summaries. Your agent retrieves what matters to its task, then expands the
              supporting evidence. Summaries can be pending or stale.
            </p>
            <p>
              This illustrative exchange recovers why the team is keeping the old importer and who
              owns the remaining validation.
            </p>
          </div>
          <ClaudeMcpExample />
        </section>

        <section className={styles.contribute} aria-labelledby="report-in-title">
          <div>
            <h2 id="report-in-title">{AGENTS_HUB.reportIn.title}</h2>
            <p>{AGENTS_HUB.reportIn.body}</p>
          </div>
          <aside className={styles.note} aria-label={AGENTS_HUB.example.label}>
            <h3>{AGENTS_HUB.example.title}</h3>
            <blockquote>
              “The new importer passed the smoke check. Priya’s backfill validation is still open.”
            </blockquote>
            <p>{AGENTS_HUB.example.body}</p>
            <p>Save notes on request or under an established, scoped reporting agreement.</p>
            <p className={styles.boundary}>{AGENTS_HUB.example.boundary}</p>
          </aside>
        </section>

        <section id="agent-access" className={styles.access} aria-labelledby="read-out-title">
          <div className={styles.accessHeading}>
            <h2 id="read-out-title">{AGENTS_HUB.readOut.title}</h2>
            <div data-agent-setup-prerequisites>
              <h3>{AGENTS_HUB.setupPrerequisite.title}</h3>
              <p>{AGENTS_HUB.setupPrerequisite.body}</p>
            </div>
          </div>
          <AgentSetupCard variant="compact" className={styles.setup} />
          <p className={styles.setupNote}>
            Sign in or create an account, choose your team, and approve access in the browser.
          </p>
          <Link className={styles.textLink} href={AGENTS_HUB.installGuide.href}>
            {AGENTS_HUB.installGuide.label}
          </Link>
        </section>
      </MarketingContainer>
      <MarketingCtaBand title={AGENTS_HUB.cta.title} body={AGENTS_HUB.cta.body} />
    </main>
  );
}
