import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingProductScreenshot } from '@/components/marketing/product-screenshot';
import { PRODUCT_TOUR } from '@/components/marketing/product-tour/content';
import { PUBLIC_DEMO_STORY } from '@/components/marketing/public-demo-story';
import heading from '@/components/marketing/public-heading.module.css';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { PRODUCT_TOUR_DOCUMENT } from '@/components/marketing/use-cases/public-documents';
import { buildPublicStructuredData } from '@/lib/public-site';
import { getSiteUrl } from '@/lib/site-url';

export function ProductTourPage() {
  return (
    <main id="main" tabIndex={-1} data-product-tour>
      <EditorialStructuredData
        data={buildPublicStructuredData(PRODUCT_TOUR_DOCUMENT, getSiteUrl())}
      />
      <header className="border-b border-border">
        <MarketingContainer className="py-16 sm:py-24 lg:py-28">
          <h1 className={styles.displayTitle}>{PRODUCT_TOUR.title}</h1>
          <p className="mt-7 max-w-2xl text-lg leading-8 text-fg-muted sm:text-xl">
            {PRODUCT_TOUR.summary}
          </p>
        </MarketingContainer>
      </header>

      <section id="demo" className="border-b border-border" aria-labelledby="tour-example">
        <MarketingContainer className="py-12 sm:py-16">
          <h2 id="tour-example" className={`${heading.h2} text-2xl`}>
            A login issue, from report to follow-up
          </h2>
          <p className="mt-3 text-fg-muted">Illustrative example</p>
          <ol className="mt-6 grid gap-6 sm:grid-cols-3">
            {PUBLIC_DEMO_STORY.landing.events.map((event) => (
              <li key={event.id}>
                <p className="text-sm text-fg-muted">{event.source}</p>
                <h3 className={`${heading.cardTitle} mt-2`}>{event.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-fg-muted">{event.detail}</p>
              </li>
            ))}
          </ol>
          <p className="mt-6 max-w-2xl text-fg-muted">
            Ask what changed before the customer call. The answer connects the report, investigation
            and merge and shows what remains to verify. You can also ask “What did I work on this
            week?” to review the captured activity you can see.
          </p>
        </MarketingContainer>
      </section>

      <ol className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24">
        {PRODUCT_TOUR.steps.map((step, index) => (
          <li
            key={step.file}
            className="grid gap-8 border-b border-border py-14 first:pt-0 last:border-b-0 last:pb-0 lg:grid-cols-[13rem_minmax(0,1fr)]"
            data-tour-step={step.index}
          >
            <div>
              <p className="font-mono text-[0.68rem] tracking-[0.14em] text-signal uppercase">
                Step {step.index}
              </p>
              <h2 className={`${heading.h2} mt-4 text-2xl sm:text-3xl`}>{step.headline}</h2>
              <p className="mt-4 text-sm leading-7 text-fg-muted sm:text-base">{step.caption}</p>
            </div>
            <div className="grid gap-4">
              <div className={step.mobileFile ? 'hidden md:block' : undefined}>
                <MarketingProductScreenshot
                  file={step.file}
                  alt={step.alt}
                  caption={step.caption}
                  reshoot={step.reshoot}
                  priority={index === 0}
                />
              </div>
              {step.mobileFile ? (
                <div className="md:hidden">
                  <MarketingProductScreenshot
                    file={step.mobileFile}
                    alt={step.alt}
                    caption={step.caption}
                    reshoot={step.reshoot}
                    frame="portrait"
                  />
                </div>
              ) : null}
            </div>
          </li>
        ))}
      </ol>

      <MarketingCtaBand
        title={PRODUCT_TOUR.closingTitle}
        body={PRODUCT_TOUR.closingBody}
        firstRun
        sourceIntent="slack"
      />
    </main>
  );
}
