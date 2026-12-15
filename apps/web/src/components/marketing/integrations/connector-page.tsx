import { ArrowRight, Check, LockKeyhole, Sparkles } from 'lucide-react';
import Link from 'next/link';

import {
  findConnector,
  type ConnectorContent,
} from '@/components/marketing/integrations/connector-content';
import { ConnectorPreview } from '@/components/marketing/integrations/connector-preview';
import { connectorStructuredData } from '@/components/marketing/integrations/connector-structured-data';
import styles from '@/components/marketing/integrations/integration-detail.module.css';
import {
  IntegrationFaqList,
  IntegrationHero,
} from '@/components/marketing/integrations/integration-page-parts';
import { WorksWithGuidance } from '@/components/marketing/integrations/works-with-sections';
import kit from '@/components/marketing/kit/kit.module.css';
import { PublicSection, SectionHeading } from '@/components/marketing/kit/page-hero';
import { MarketingDisclosure } from '@/components/marketing/marketing-disclosure';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingProductScreenshot } from '@/components/marketing/product-screenshot';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { ProviderLogo } from '@/components/provider-logo';
import { PublicSessionBranch } from '@/components/public-session-branch';
import { PublicShell } from '@/components/public-shell';
import { cn } from '@/lib/utils';

export function ConnectorPage({ connector }: { connector: ConnectorContent }) {
  return (
    <PublicShell footerLabel={`${connector.name} integration`} currentSection="integrations">
      <StructuredDataScript data={connectorStructuredData(connector)} />
      <main id="main" tabIndex={-1} className={styles.page}>
        <ConnectorHero connector={connector} />
        <TruthBoundary connector={connector} />
        {connector.guidance ? (
          <WorksWithGuidance name={connector.name} guidance={connector.guidance} />
        ) : null}
        <WorkedScenario connector={connector} />
        {connector.screenshot ? (
          <PublicSection aria-label={`${connector.name} in The Timeline`}>
            <MarketingProductScreenshot
              file={connector.screenshot.file}
              alt={connector.screenshot.alt}
              caption={connector.screenshot.caption}
            />
          </PublicSection>
        ) : null}
        <SetupAndPrivacy connector={connector} />
        <Faq connector={connector} />
        <Related connector={connector} />
        <FinalCta connector={connector} />
      </main>
    </PublicShell>
  );
}

function ConnectAction({ connector }: { connector: ConnectorContent }) {
  return (
    <PublicSessionBranch
      signedOut={
        <Link href="/sign-up" className={kit.button}>
          Start free
          <ArrowRight aria-hidden="true" size={16} />
        </Link>
      }
      signedIn={
        <Link href="/app/connections" className={kit.button}>
          {`Connect ${connector.name}`}
          <ArrowRight aria-hidden="true" size={16} />
        </Link>
      }
    />
  );
}

function helpHref(connector: ConnectorContent) {
  return connector.slug === 'slack' ? '/help/slack' : '/help/integrations';
}

function ConnectorHero({ connector }: { connector: ConnectorContent }) {
  return (
    <IntegrationHero
      identity={
        <>
          <ProviderLogo src={connector.logo} size="md" />
          <span>{connector.name} · Native integration</span>
        </>
      }
      title={connector.hero}
      lede={connector.intro}
      actions={
        <>
          <ConnectAction connector={connector} />
          <Link href="#how-it-works" className={kit.textLink}>
            See how it fits
          </Link>
        </>
      }
      note={`You choose the sources. ${connector.name} stays where your team works.`}
      visual={<ConnectorPreview connector={connector} />}
      nav={
        <>
          <a href="#truth-boundary">What comes in</a>
          <a href="#how-it-works">In practice</a>
          <a href="#setup">Setup & permissions</a>
          <a href={helpHref(connector)}>Connection help</a>
        </>
      }
    />
  );
}

function TruthBoundary({ connector }: { connector: ConnectorContent }) {
  return (
    <PublicSection aria-labelledby="truth-boundary">
      <SectionHeading
        id="truth-boundary"
        kicker="What comes in"
        title={`What Timeline keeps, and what stays in ${connector.name}.`}
      />
      <div className={styles.twoUp}>
        <div className={cn(kit.panel, styles.block, styles.blockLead)}>
          <h3 className={styles.blockTitle}>Timeline captures</h3>
          <p>{connector.captureStatement}</p>
          <MarketingDisclosure summary="See supported records">
            <ul className={styles.bullets}>
              {connector.capturedRecords.map((record) => (
                <li key={record}>{record}</li>
              ))}
            </ul>
          </MarketingDisclosure>
        </div>
        <div className={cn(kit.panel, styles.block)}>
          <h3 className={styles.blockTitle}>{connector.name} remains</h3>
          <p>{connector.providerStatement}</p>
        </div>
      </div>
    </PublicSection>
  );
}

function WorkedScenario({ connector }: { connector: ConnectorContent }) {
  return (
    <PublicSection id="how-it-works" aria-labelledby="scenario" tint>
      <SectionHeading
        id="scenario"
        kicker="In practice"
        title={connector.scenario.title}
        lede={connector.scenario.situation}
        split
      />
      <ol className={cn(styles.steps, styles.stepsRow)}>
        {connector.scenario.chronology.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <div className={styles.outcome}>
        <span>Result</span>
        <p>{connector.scenario.result}</p>
      </div>
    </PublicSection>
  );
}

function SetupAndPrivacy({ connector }: { connector: ConnectorContent }) {
  return (
    <PublicSection aria-labelledby="setup">
      <div className={styles.twoUp}>
        <article className={cn(kit.panel, styles.block)}>
          <span className={styles.blockIcon} aria-hidden="true">
            <Sparkles size={18} />
          </span>
          <h2 id="setup" className={styles.blockTitle}>
            Setup overview
          </h2>
          <ol className={styles.steps}>
            {connector.setup.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <Link href={helpHref(connector)} className={styles.link}>
            Setup and troubleshooting help
          </Link>
        </article>
        <article className={cn(kit.panel, styles.block)}>
          <span className={styles.blockIcon} aria-hidden="true">
            <LockKeyhole size={18} />
          </span>
          <h2 className={styles.blockTitle}>Permissions and privacy</h2>
          <MarketingDisclosure summary="Read permissions and privacy details">
            <ul className={styles.checks}>
              {connector.permissions.map((item) => (
                <li key={item}>
                  <Check aria-hidden="true" size={16} />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </MarketingDisclosure>
          <details className={styles.limits}>
            <summary id="limitations">Capture limits and recovery</summary>
            <ul className={styles.bullets}>
              {connector.captureLimits.map((limitation) => (
                <li key={limitation}>{limitation}</li>
              ))}
            </ul>
            <Link href={`/help/capture-limits#${connector.slug}`} className={styles.link}>
              Detailed history and recovery limits
            </Link>
          </details>
        </article>
      </div>
    </PublicSection>
  );
}

function Faq({ connector }: { connector: ConnectorContent }) {
  return (
    <PublicSection aria-labelledby="faq">
      <div className={styles.split}>
        <h2 id="faq" className={styles.splitTitle}>
          Questions, answered
        </h2>
        <IntegrationFaqList items={connector.faqs} />
      </div>
    </PublicSection>
  );
}

function Related({ connector }: { connector: ConnectorContent }) {
  const related = connector.related.map(findConnector).filter((item) => item !== undefined);
  return (
    <PublicSection aria-labelledby="related">
      <SectionHeading id="related" title="Continue across the work" />
      <ul className={kit.cards}>
        {related.map((item) => (
          <li key={item.slug} className={styles.cardItem}>
            <Link href={`/integrations/${item.slug}`} className={cn(kit.card, styles.relatedCard)}>
              <ProviderLogo src={item.logo} size="md" />
              <h3 className={kit.cardTitle}>{item.name}</h3>
              <span className={kit.cardMore}>
                Explore integration <ArrowRight aria-hidden="true" size={16} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </PublicSection>
  );
}

function FinalCta({ connector }: { connector: ConnectorContent }) {
  return (
    <section className={kit.cta} aria-labelledby="cta">
      <MarketingContainer>
        <div className={cn(kit.ctaPanel, kit.reveal)}>
          <div>
            <h2 id="cta" className={kit.ctaTitle}>
              Bring {connector.name} into the picture.
            </h2>
            <p className={kit.ctaBody}>
              Start with the sources your team uses. Keep their history together, with the evidence
              behind the work.
            </p>
          </div>
          <div className={kit.ctaAction}>
            <ConnectAction connector={connector} />
          </div>
        </div>
      </MarketingContainer>
    </section>
  );
}
