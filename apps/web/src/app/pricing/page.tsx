import type { Metadata } from 'next';
import Link from 'next/link';

import { SEE_IT_FIRST_HREF, SEE_IT_FIRST_LABEL } from '@/components/marketing/copy';
import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { PricingFaq } from '@/components/marketing/pricing-faq';
import styles from '@/components/marketing/pricing-page.module.css';
import { PricingPlanGrid } from '@/components/marketing/pricing-plan-grid';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { PUBLIC_PRICING } from '@/lib/public-pricing';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';

const PRICING_DOCUMENT = PUBLIC_DOCUMENT_REGISTRY.require('/pricing');
export const metadata: Metadata = metadataForPublicDocument(PRICING_DOCUMENT);

export default function PricingPage() {
  return (
    <main id="main" tabIndex={-1} className={styles.page}>
      <EditorialStructuredData data={buildPublicStructuredData(PRICING_DOCUMENT, getSiteUrl())} />
      <MarketingContainer>
        <header className={styles.hero}>
          <h1>Start free. No card required.</h1>
          <div>
            <p>
              {`Bring your team’s work together in one record. Start with up to ${PUBLIC_PRICING.freeMembersWord} members and upgrade to Team whenever you need it.`}
            </p>
            <nav className={styles.actions} aria-label="Pricing options">
              <Link href={SEE_IT_FIRST_HREF} className={styles.textLink}>
                {SEE_IT_FIRST_LABEL}
              </Link>
            </nav>
          </div>
        </header>
        <section className={styles.plans} aria-labelledby="pricing-plans-title">
          <div className={styles.planHeading}>
            <h2 id="pricing-plans-title">Choose how you pay.</h2>
            <p>Prices are in USD and exclude applicable taxes calculated at checkout.</p>
          </div>
          <PricingPlanGrid />
        </section>
        <section className={`${styles.section} ${styles.billing}`} aria-labelledby="billing-title">
          <h2 id="billing-title">Understand the usage allowance.</h2>
          <ul>
            <li>
              {`Free includes ${PUBLIC_PRICING.freeIncludedUsage} per month at internal rates. Each paid Team seat adds ${PUBLIC_PRICING.teamIncludedUsagePerSeat} to the shared monthly pool. These are usage allowances, not cash credits.`}
            </li>
            <li>
              AI answers, source analysis, background record maintenance, and Timeline’s meeting bot
              draw from the same monthly allowance.
            </li>
            <li>
              {`AI processing consumes ${PUBLIC_PRICING.aiCostMultiplierWord} reported model cost. Timeline’s meeting bot consumes ${PUBLIC_PRICING.meetingBotPerMinute} per minute, including joining and waiting. A ${PUBLIC_PRICING.sampleCaptureMinutes}-minute capture therefore consumes ${PUBLIC_PRICING.sampleCaptureCost} before any separate AI processing.`}
            </li>
            <li>
              Importing Granola notes has no meeting-bot per-minute charge. Ordinary ingestion and
              storage are bundled and subject to fair-use limits. AI analysis of those records still
              uses the allowance.
            </li>
            <li>
              When Included usage runs out, new billable processing pauses and existing records stay
              accessible. Team admins can enable extra usage with a monthly spending cap.
            </li>
            <li>
              <Link href="/help/billing">How billing, limits and cancellation work</Link>
            </li>
          </ul>
        </section>
        <section
          className={`${styles.section} ${styles.billing}`}
          aria-labelledby="pricing-faq-title"
        >
          <h2 id="pricing-faq-title">Before you get started.</h2>
          <PricingFaq />
        </section>
      </MarketingContainer>
      <MarketingCtaBand
        title="Try it with your first source."
        body={`Invite up to ${PUBLIC_PRICING.freeMembersWord} members to your Free workspace.`}
      />
    </main>
  );
}
