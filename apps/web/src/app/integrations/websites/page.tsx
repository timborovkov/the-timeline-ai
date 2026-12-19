import { ArrowRight, CalendarClock, History, Quote } from 'lucide-react';
import Link from 'next/link';

import { IntegrationPreview } from '@/components/marketing/integrations/connector-preview';
import { WEBSITES_PUBLIC_DOCUMENT } from '@/components/marketing/integrations/connector-public-documents';
import styles from '@/components/marketing/integrations/integration-detail.module.css';
import {
  IntegrationFaqList,
  IntegrationHero,
} from '@/components/marketing/integrations/integration-page-parts';
import kit from '@/components/marketing/kit/kit.module.css';
import { PublicSection } from '@/components/marketing/kit/page-hero';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { PublicShell } from '@/components/public-shell';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';

export const metadata = metadataForPublicDocument(WEBSITES_PUBLIC_DOCUMENT);

const benefits = [
  {
    icon: CalendarClock,
    title: 'Check in automatically',
    text: 'Scan on demand, or set a daily or weekly schedule when scheduling is enabled.',
  },
  {
    icon: History,
    title: 'See what changed',
    text: 'New captures join your timeline. Earlier versions and citations stay available.',
  },
  {
    icon: Quote,
    title: 'Ask with context',
    text: 'Your team’s answers use the latest ready pages, with citations back to the source.',
  },
];

const details = [
  {
    question: 'What can I scan?',
    answer:
      'Up to five public pages on the same site, with permission to submit them. Login-protected pages aren’t supported. Captures are visible to your team. Any resulting record changes follow your workspace policy.',
  },
  {
    question: 'How do schedules and limits work?',
    answer:
      'Members can scan on demand. Admins can set daily or weekly schedules in the team’s timezone once scheduling is enabled, on every plan. Up to 100 websites per team, one scan at a time, and at least an hour between scans of the same site. Billing limits also apply.',
  },
  {
    question: 'Can I scan from chat or an agent?',
    answer: (
      <>
        Use <code>/crawl</code> in Telegram or <code>/timeline crawl</code> in Slack. Both ask you
        to confirm the scan first. Scoped MCP and HTTP access are also available.
      </>
    ),
  },
  {
    question: 'What happens when I remove a website?',
    answer: (
      <>
        Future scans stop; captured history stays. Firecrawl processes public page content. Read our{' '}
        <Link href="/privacy">Privacy Policy</Link> for provider retention and erasure details.
      </>
    ),
  },
];

export default function WebsiteIntegrationPage() {
  return (
    <PublicShell currentSection="integrations" footerLabel="Website sources">
      <main id="main" tabIndex={-1} className={styles.page}>
        <IntegrationHero
          identity={
            <>
              <span className={styles.blockIcon} aria-hidden="true">
                <History size={18} />
              </span>
              <span>Websites · Public page capture</span>
            </>
          }
          title={
            <>
              Websites change.
              <br />
              Keep the context.
            </>
          }
          lede="Follow your company’s website or another public site. Bring the changes into your team’s timeline."
          actions={
            <Link href="/app/connections/websites" className={kit.button}>
              Add a website
              <ArrowRight aria-hidden="true" size={16} />
            </Link>
          }
          visual={
            <IntegrationPreview
              title="A website, over time."
              mark={<History size={20} aria-hidden="true" />}
              records={[
                {
                  time: 'Mon',
                  label: 'Pricing page captured',
                  detail: 'The current public offer joins the timeline.',
                },
                {
                  time: 'Fri',
                  label: 'A new version captured',
                  detail:
                    'The latest ready page can be used in answers. Earlier captures stay available.',
                },
              ]}
              resultTitle="Keep the source behind the answer."
              result="Inspect the captured page and its history when the live website has moved on."
              caption="Illustrative example · Public website captures"
            />
          }
        />

        <PublicSection aria-label="What website capture gives you">
          <ul className={kit.cards}>
            {benefits.map(({ icon: Icon, title, text }) => (
              <li key={title} className={kit.card}>
                <span className={kit.cardIcon} aria-hidden="true">
                  <Icon size={18} />
                </span>
                <h2 className={kit.cardTitle}>{title}</h2>
                <p className={kit.cardBody}>{text}</p>
              </li>
            ))}
          </ul>
        </PublicSection>

        <PublicSection aria-labelledby="website-details">
          <div className={styles.split}>
            <h2 id="website-details" className={styles.splitTitle}>
              A few useful details
            </h2>
            <IntegrationFaqList items={details} />
          </div>
        </PublicSection>

        <MarketingCtaBand
          title="Start with one public website."
          body="Scan it on demand. Captured pages join your team’s timeline with citations back to the source."
        />
      </main>
    </PublicShell>
  );
}
