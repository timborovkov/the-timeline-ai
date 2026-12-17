import { ArrowRight, CalendarClock, Hand } from 'lucide-react';
import Link from 'next/link';

import { IntegrationPreview } from '@/components/marketing/integrations/connector-preview';
import { TELEGRAM_PUBLIC_DOCUMENT } from '@/components/marketing/integrations/connector-public-documents';
import styles from '@/components/marketing/integrations/integration-detail.module.css';
import { IntegrationHero } from '@/components/marketing/integrations/integration-page-parts';
import { TELEGRAM_PAGE } from '@/components/marketing/integrations/telegram-content';
import kit from '@/components/marketing/kit/kit.module.css';
import { PublicSection, SectionHeading } from '@/components/marketing/kit/page-hero';
import { MarketingProductScreenshot } from '@/components/marketing/product-screenshot';
import { MarketingCtaBand, StartFreeLink } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { ProviderLogo } from '@/components/provider-logo';
import { PublicSessionBranch } from '@/components/public-session-branch';
import { PublicShell } from '@/components/public-shell';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import { cn } from '@/lib/utils';

export function TelegramIntegrationPage() {
  return (
    <PublicShell footerLabel="Telegram integration" currentSection="integrations">
      <StructuredDataScript
        data={buildPublicStructuredData(TELEGRAM_PUBLIC_DOCUMENT, getSiteUrl())}
      />
      <main id="main" tabIndex={-1} data-telegram-integration className={styles.page}>
        <IntegrationHero
          identity={
            <>
              <ProviderLogo src="/connectors/telegram.svg" size="md" />
              <span>Telegram · Deliberate capture</span>
            </>
          }
          title={TELEGRAM_PAGE.title}
          lede={TELEGRAM_PAGE.summary}
          actions={
            <>
              <StartFreeLink className={kit.button} />
              <PublicSessionBranch
                signedOut={
                  <Link href="#telegram-capture" className={kit.textLink}>
                    See what joins the record
                  </Link>
                }
                signedIn={
                  <Link href={TELEGRAM_PAGE.setupHref} className={kit.textLink}>
                    {TELEGRAM_PAGE.setupLabel}
                    <ArrowRight aria-hidden="true" size={16} />
                  </Link>
                }
              />
            </>
          }
          note="Link the chats you choose. Your whole Telegram account is not synced."
          visual={
            <IntegrationPreview
              title="A message worth keeping."
              mark={<ProviderLogo src="/connectors/telegram.svg" size="sm" />}
              records={[
                {
                  time: '08:46',
                  label: 'Acme launch group',
                  detail: '“What does the next engineer need to finish?”',
                },
                {
                  time: '11:40',
                  label: 'Linear · ENG-241',
                  detail: 'Backfill validation remains open.',
                },
              ]}
              resultTitle="The handoff stays connected to the work."
              result="The message joins the project’s history alongside the task, with its sender, time and source intact."
              caption="Illustrative example · Telegram and Linear evidence"
            />
          }
        />

        <PublicSection id="telegram-capture" aria-labelledby="telegram-capture-title" tint>
          <SectionHeading
            id="telegram-capture-title"
            kicker="What comes in"
            title="Messages, files and voice memos join the record."
            lede={TELEGRAM_PAGE.captured}
            split
          />
          <MarketingProductScreenshot
            file={TELEGRAM_PAGE.screenshot.file}
            alt={TELEGRAM_PAGE.screenshot.alt}
            caption={TELEGRAM_PAGE.screenshot.caption}
          />
        </PublicSection>

        <PublicSection>
          <div className={styles.twoUp}>
            <section className={cn(kit.panel, styles.block, styles.blockLead)}>
              <span className={styles.blockIcon} aria-hidden="true">
                <Hand size={18} />
              </span>
              <h2 className={styles.blockTitle}>
                Capture is deliberate, not a silent account sync.
              </h2>
              <p>{TELEGRAM_PAGE.boundary}</p>
              <Link href="/guides/telegram-summary-bot-for-work-groups" className={styles.link}>
                How to bind a Telegram work group
              </Link>
            </section>
            <section className={cn(kit.panel, styles.block)}>
              <span className={styles.blockIcon} aria-hidden="true">
                <CalendarClock size={18} />
              </span>
              <h2 className={styles.blockTitle}>Get the workspace update in Telegram.</h2>
              <p>{TELEGRAM_PAGE.dailyUpdate}</p>
              <Link href="/guides/automate-daily-team-updates-in-slack" className={styles.link}>
                Automate daily team updates
              </Link>
            </section>
          </div>
        </PublicSection>

        <MarketingCtaBand
          title="Link one Telegram group."
          body="Messages, files and voice memos join the work record with their source. Ask The Timeline questions without leaving the chat."
        />
      </main>
    </PublicShell>
  );
}
