import { ArrowDown } from 'lucide-react';

import kit from '@/components/marketing/kit/kit.module.css';
import { PageHero, PublicSection, SectionHeading } from '@/components/marketing/kit/page-hero';
import page from '@/components/marketing/product-pages.module.css';
import { MarketingProductScreenshot } from '@/components/marketing/product-screenshot';
import { PRODUCT_TOUR } from '@/components/marketing/product-tour/content';
import { MarketingCtaBand, StartFreeLink } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';

const stepId = (index: string) => `tour-step-${index}`;

export function ProductTourPage() {
  const total = PRODUCT_TOUR.steps.length;

  return (
    <main id="main" tabIndex={-1} data-product-tour>
      <StructuredDataScript
        data={buildPublicStructuredData(
          PUBLIC_DOCUMENT_REGISTRY.require(PRODUCT_TOUR.route),
          getSiteUrl(),
        )}
      />
      <PageHero
        kicker={PRODUCT_TOUR.eyebrow}
        title={PRODUCT_TOUR.title}
        lede={PRODUCT_TOUR.summary}
        actions={
          <>
            <StartFreeLink className={kit.button} />
            <a href="#demo" className={kit.textLink}>
              Start the walkthrough
              <ArrowDown aria-hidden="true" size={16} />
            </a>
          </>
        }
        visual={
          <nav className={page.tourMap} aria-labelledby="tour-map-title">
            <p id="tour-map-title" className={page.tourMapHead}>
              {PRODUCT_TOUR.mapTitle}
              <span>{total} steps</span>
            </p>
            <ol>
              {PRODUCT_TOUR.steps.map((step) => (
                <li key={step.index}>
                  <a href={`#${stepId(step.index)}`} className={page.tourMapLink}>
                    <span className={page.stepNumber} aria-hidden="true">
                      {step.index}
                    </span>
                    <span>
                      <strong>{step.headline}</strong>
                      <small>{step.view}</small>
                    </span>
                    <ArrowDown aria-hidden="true" size={16} />
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        }
      />

      <PublicSection id="demo" aria-labelledby="tour-example" reveal={false}>
        <SectionHeading
          id="tour-example"
          split
          title={PRODUCT_TOUR.walkthroughTitle}
          lede={PRODUCT_TOUR.walkthroughBody}
        />
        <ol className={page.tourSteps}>
          {PRODUCT_TOUR.steps.map((step, index) => {
            const next = PRODUCT_TOUR.steps[index + 1];
            return (
              <li
                key={step.file}
                id={stepId(step.index)}
                className={page.tourStep}
                data-tour-step={step.index}
              >
                <span className={page.stepNumber} aria-hidden="true">
                  {step.index}
                </span>
                <div className={`${page.tourStepBody} ${page.rise}`}>
                  <div className={page.tourStepCopy}>
                    <div>
                      <p className={page.tourProgress}>
                        Step {index + 1} of {total} · {step.view}
                      </p>
                      <h3 className={page.tourStepTitle}>{step.headline}</h3>
                    </div>
                    <p className={page.tourStepCaption}>{step.caption}</p>
                  </div>
                  <div className={step.mobileFile ? 'hidden md:block' : undefined}>
                    <MarketingProductScreenshot
                      file={step.file}
                      alt={step.alt}
                      caption={step.alt}
                      chrome="media"
                      reshoot={step.reshoot}
                      priority={index === 0}
                    />
                  </div>
                  {step.mobileFile ? (
                    <div className="md:hidden">
                      <MarketingProductScreenshot
                        file={step.mobileFile}
                        alt={step.alt}
                        caption={step.alt}
                        chrome="media"
                        reshoot={step.reshoot}
                        frame="portrait"
                      />
                    </div>
                  ) : null}
                  {next ? (
                    <a href={`#${stepId(next.index)}`} className={page.tourNext}>
                      <ArrowDown aria-hidden="true" size={16} />
                      Next: {next.headline}
                    </a>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      </PublicSection>

      <MarketingCtaBand
        title={PRODUCT_TOUR.closingTitle}
        body={PRODUCT_TOUR.closingBody}
        firstRun
        sourceIntent="slack"
      />
    </main>
  );
}
