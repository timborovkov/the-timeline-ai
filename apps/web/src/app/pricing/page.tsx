import type { Metadata } from 'next';

import { SEE_IT_FIRST_HREF, SEE_IT_FIRST_LABEL } from '@/components/marketing/copy';
import {
  ArrowLink,
  PageHero,
  PublicSection,
  SectionHeading,
} from '@/components/marketing/kit/page-hero';
import { PricingFaq } from '@/components/marketing/pricing-faq';
import styles from '@/components/marketing/pricing-page.module.css';
import { PricingPlanGrid } from '@/components/marketing/pricing-plan-grid';
import page from '@/components/marketing/product-pages.module.css';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { PUBLIC_PRICING } from '@/lib/public-pricing';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';

const PRICING_DOCUMENT = PUBLIC_DOCUMENT_REGISTRY.require('/pricing');
export const metadata: Metadata = metadataForPublicDocument(PRICING_DOCUMENT);

const USAGE_RULES = [
  {
    label: 'What you get',
    body: `Free includes ${PUBLIC_PRICING.freeIncludedUsage} per month at internal rates. Each paid Team seat adds ${PUBLIC_PRICING.teamIncludedUsagePerSeat} to the shared monthly pool. These are usage allowances, not cash credits.`,
  },
  {
    label: 'What uses it',
    body: 'AI answers, source analysis, background record maintenance, and Timeline’s meeting bot draw from the same monthly allowance.',
  },
  {
    label: 'How it is counted',
    body: `AI processing consumes ${PUBLIC_PRICING.aiCostMultiplierWord} reported model cost. Timeline’s meeting bot consumes ${PUBLIC_PRICING.meetingBotPerMinute} per minute, including joining and waiting. A ${PUBLIC_PRICING.sampleCaptureMinutes}-minute capture therefore consumes ${PUBLIC_PRICING.sampleCaptureCost} before any separate AI processing.`,
  },
  {
    label: 'What is bundled',
    body: 'Importing Granola notes has no meeting-bot per-minute charge. Ordinary ingestion and storage are bundled and subject to fair-use limits. AI analysis of those records still uses the allowance.',
  },
  {
    label: 'When it runs out',
    body: 'When Included usage runs out, new billable processing pauses and existing records stay accessible. Team admins can enable extra usage with a monthly spending cap.',
  },
] as const;

export default function PricingPage() {
  return (
    <main id="main" tabIndex={-1} className={styles.page}>
      <StructuredDataScript data={buildPublicStructuredData(PRICING_DOCUMENT, getSiteUrl())} />
      <PageHero
        className={styles.hero}
        kicker="Pricing"
        title="Start free. No card required."
        lede={`Bring your team’s work together in one record. Start with up to ${PUBLIC_PRICING.freeMembersWord} members and upgrade to Team whenever you need it.`}
        actions={
          <nav aria-label="Pricing options">
            <ArrowLink href={SEE_IT_FIRST_HREF}>{SEE_IT_FIRST_LABEL}</ArrowLink>
          </nav>
        }
      />

      <PublicSection
        rule={false}
        reveal={false}
        className={styles.plans}
        aria-labelledby="pricing-plans-title"
      >
        <div className={styles.planHeading}>
          <h2 id="pricing-plans-title">Choose how you pay.</h2>
          <p>Prices are in USD and exclude applicable taxes calculated at checkout.</p>
        </div>
        <PricingPlanGrid />
      </PublicSection>

      <PublicSection aria-labelledby="billing-title">
        <div className={page.split}>
          <div className={page.splitCopy}>
            <SectionHeading id="billing-title" title="Understand the usage allowance." />
            <dl className={styles.allowances} aria-label="Monthly Included usage">
              <div>
                <dt>Free workspace</dt>
                <dd>
                  {PUBLIC_PRICING.freeIncludedUsage}
                  <span> / month</span>
                </dd>
              </div>
              <div>
                <dt>Each paid Team seat</dt>
                <dd>
                  +{PUBLIC_PRICING.teamIncludedUsagePerSeat}
                  <span> / month, pooled</span>
                </dd>
              </div>
            </dl>
          </div>
          <div>
            <dl className={styles.rules}>
              {USAGE_RULES.map((rule) => (
                <div key={rule.label}>
                  <dt>{rule.label}</dt>
                  <dd>{rule.body}</dd>
                </div>
              ))}
            </dl>
            <ArrowLink href="/help/billing" className={styles.billingLink}>
              How billing, limits and cancellation work
            </ArrowLink>
          </div>
        </div>
      </PublicSection>

      <PublicSection aria-labelledby="pricing-faq-title">
        <div className={page.split}>
          <div className={page.splitCopy}>
            <SectionHeading id="pricing-faq-title" title="Before you get started." />
          </div>
          <PricingFaq />
        </div>
      </PublicSection>

      <MarketingCtaBand
        title="Try it with your first source."
        body={`Invite up to ${PUBLIC_PRICING.freeMembersWord} members to your Free workspace.`}
      />
    </main>
  );
}
