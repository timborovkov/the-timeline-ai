import { ArrowRight, Plus } from 'lucide-react';
import Link from 'next/link';

import { EditorialBreadcrumb } from '@/components/marketing/editorial/editorial-breadcrumb';
import { EditorialMoreLink } from '@/components/marketing/editorial-more-link';
import { kit, PublicSection, SectionHeading } from '@/components/marketing/kit/page-hero';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingProductScreenshot } from '@/components/marketing/product-screenshot';
import { MarketingCtaBand, StartFreeLink } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import {
  findUseCaseByRoute,
  USE_CASE_HUB,
  USE_CASE_PROCESS_HEADINGS,
  type UseCaseContent,
} from '@/components/marketing/use-cases/content';
import { USE_CASE_ICONS } from '@/components/marketing/use-cases/use-case-icons';
import styles from '@/components/marketing/use-cases/use-case-page.module.css';
import { UseCasePreview } from '@/components/marketing/use-cases/use-case-preview';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import { cn } from '@/lib/utils';

export function UseCasePage({ useCase }: { useCase: UseCaseContent }) {
  const related = useCase.relatedRoutes.map(findUseCaseByRoute);
  const features = (useCase.featureRoutes ?? []).map(findUseCaseByRoute);
  const afterSubhead = useCase.screenshots.filter((shot) => shot.placement === 'after-subhead');
  const afterHowItWorks = useCase.screenshots.filter(
    (shot) => shot.placement === 'after-how-it-works',
  );
  const notes = [
    { title: 'What it needs', body: useCase.needs },
    { title: 'Who it’s for', body: useCase.whoItsFor },
    { title: 'What to know', body: useCase.boundary },
  ].filter((note): note is { title: string; body: string } => Boolean(note.body));
  const blocks = useCase.blocks ?? [];

  const example = (
    <figure className={styles.example} aria-label={useCase.example.label}>
      <div className={styles.exampleHead}>
        <span>{useCase.example.label}</span>
        <span>Illustrative</span>
      </div>
      <div className={styles.exampleBody}>
        {useCase.example.title ? (
          <p className={kit.bubbleQuestion}>{useCase.example.title}</p>
        ) : null}
        <ol className={styles.exampleSteps}>
          {useCase.example.lines.map((line, index) => (
            <li key={line}>
              <span className={kit.mono} aria-hidden="true">
                {String(index + 1).padStart(2, '0')}
              </span>
              <span>{line}</span>
            </li>
          ))}
        </ol>
      </div>
    </figure>
  );

  return (
    <main id="main" tabIndex={-1} data-use-case-route={useCase.route}>
      <StructuredDataScript
        data={buildPublicStructuredData(
          PUBLIC_DOCUMENT_REGISTRY.require(useCase.route),
          getSiteUrl(),
        )}
      />
      <article>
        <header className={cn(kit.hero, styles.hero)}>
          <MarketingContainer>
            <EditorialBreadcrumb
              items={[
                { href: '/', label: 'The Timeline' },
                { href: USE_CASE_HUB.route, label: 'Use cases' },
                { label: useCase.navLabel },
              ]}
            />
            <div className={kit.heroGrid}>
              <div>
                <p className={kit.kicker}>{useCase.eyebrow}</p>
                <h1 className={kit.heroTitle}>{useCase.title}</h1>
                <p className={kit.heroLede}>{useCase.summary}</p>
                {useCase.problemLine ? (
                  <p className={kit.heroNote}>{useCase.problemLine}</p>
                ) : null}
                <div className={kit.heroActions}>
                  <StartFreeLink className={kit.button} />
                  <a href="#product-view" className={kit.textLink}>
                    See it in the product <ArrowRight size={16} aria-hidden="true" />
                  </a>
                </div>
              </div>
              <div className={kit.heroVisual}>
                <UseCasePreview useCase={useCase} />
              </div>
            </div>
          </MarketingContainer>
        </header>

        <PublicSection aria-labelledby="how-it-works-title">
          <div className={styles.process}>
            <div>
              <SectionHeading
                id="how-it-works-title"
                kicker="How it works"
                title={USE_CASE_PROCESS_HEADINGS[useCase.slug]}
              />
              {useCase.howItWorks ? (
                <ol className={styles.steps}>
                  {useCase.howItWorks.map((paragraph, index) => (
                    <li key={paragraph}>
                      <span aria-hidden="true">{index + 1}</span>
                      <p>{paragraph}</p>
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
            {example}
          </div>
        </PublicSection>

        <PublicSection id="product-view" aria-label="Inside The Timeline" tint>
          <SectionHeading
            title="See the work, with its context."
            lede={`Inside The Timeline · ${useCase.navLabel}`}
            split
          />
          <div className={styles.shots}>
            {afterSubhead.map((shot) => (
              <MarketingProductScreenshot
                key={shot.file}
                file={shot.file}
                alt={shot.alt}
                caption={shot.caption}
                reshoot={shot.reshoot}
                callouts={shot.callouts}
              />
            ))}
          </div>
        </PublicSection>

        {blocks.length > 0 || notes.length > 0 || afterHowItWorks.length > 0 ? (
          <PublicSection aria-labelledby="put-it-to-work-title">
            <SectionHeading id="put-it-to-work-title" title="Put it to work." />
            {blocks.length > 0 ? (
              <ul className={cn(kit.cards, blocks.length === 1 && styles.singleCard)}>
                {blocks.map((block, index) => (
                  <li key={block.title} className={kit.card}>
                    <span className={cn(kit.cardIcon, styles.number)} aria-hidden="true">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <h3 className={kit.cardTitle}>{block.title}</h3>
                    <p className={kit.cardBody}>{block.body}</p>
                  </li>
                ))}
              </ul>
            ) : null}
            {afterHowItWorks.length > 0 ? (
              <div className={styles.shots}>
                {afterHowItWorks.map((shot) => (
                  <MarketingProductScreenshot
                    key={shot.file}
                    file={shot.file}
                    alt={shot.alt}
                    caption={shot.caption}
                    reshoot={shot.reshoot}
                    callouts={shot.callouts}
                  />
                ))}
              </div>
            ) : null}
            {notes.length > 0 ? (
              <dl className={styles.notes}>
                {notes.map((note) => (
                  <div key={note.title}>
                    <dt>{note.title}</dt>
                    <dd>{note.body}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </PublicSection>
        ) : null}

        <PublicSection aria-labelledby="faq-title">
          <div className={styles.faq}>
            <SectionHeading id="faq-title" title="Common questions." />
            <div className={cn(kit.panel, styles.faqList)}>
              {useCase.faqs.map((faq) => (
                <details key={faq.question}>
                  <summary>
                    {faq.question}
                    <Plus aria-hidden="true" size={16} />
                  </summary>
                  <div className={styles.faqAnswer}>
                    <p>{faq.answer}</p>
                    <EditorialMoreLink more={faq.more} />
                  </div>
                </details>
              ))}
            </div>
          </div>
        </PublicSection>

        {features.length > 0 ? (
          <PublicSection aria-labelledby="features-title" tint>
            <SectionHeading id="features-title" title="The features behind it." />
            <ul className={kit.cards}>
              {features.map((item) => {
                const Icon = USE_CASE_ICONS[item.slug];
                return (
                  <li key={item.route} className={styles.cardItem}>
                    <Link href={item.route} className={cn(kit.card, styles.featureCard)}>
                      <span className={kit.cardIcon} aria-hidden="true">
                        <Icon size={18} />
                      </span>
                      <h3 className={kit.cardTitle}>{item.cardTitle}</h3>
                      <p className={kit.cardBody}>{item.cardBody}</p>
                      <span className={kit.cardMore}>
                        Read the use case <ArrowRight aria-hidden="true" size={16} />
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </PublicSection>
        ) : null}

        <PublicSection aria-labelledby="related-title">
          <SectionHeading
            id="related-title"
            title={useCase.kind === 'role' ? 'Other roles.' : 'Related use cases.'}
          />
          <ul className={kit.linkRows}>
            {related.map((item) => (
              <li key={item.route}>
                <Link href={item.route} className={kit.linkRow}>
                  <h3 className={kit.linkRowTitle}>{item.cardTitle}</h3>
                  <p className={kit.linkRowBody}>{item.cardBody}</p>
                  <ArrowRight aria-hidden="true" size={18} />
                </Link>
              </li>
            ))}
          </ul>
        </PublicSection>

        <MarketingCtaBand
          title="Start with the work you want to keep."
          body="Connect one place your team already talks about the work, then ask where it stands."
        />
      </article>
    </main>
  );
}
