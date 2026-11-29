import { ShieldCheck } from 'lucide-react';

import {
  GUIDE_SOURCE_SECTION_INTRO,
  GUIDE_SOURCE_SECTION_TITLE,
  guideHasSourceCards,
  type EditorialGuide,
} from '@/components/marketing/editorial/content';
import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { ProvenanceDiagram } from '@/components/marketing/editorial/provenance-diagram';
import { EditorialMoreLink } from '@/components/marketing/editorial-more-link';
import heading from '@/components/marketing/public-heading.module.css';

export function GuideMethodSections({ guide }: { guide: EditorialGuide }) {
  return (
    <>
      <section className="mx-auto max-w-5xl px-4 py-14 sm:px-6 sm:py-20">
        <EditorialSectionHeading title={guide.workflowHeading} intro={guide.workflowIntro} />
        <ol className="mt-10 grid gap-9">
          {guide.workflow.map((step) => (
            <li
              key={step.index}
              className={`${styles.workflowStep} grid grid-cols-[2rem_minmax(0,1fr)] gap-5 sm:grid-cols-[2rem_minmax(0,1fr)_minmax(12rem,0.38fr)] sm:gap-7`}
            >
              <span className={`${styles.workflowIndex} font-mono text-[0.62rem]`}>
                {step.index}
              </span>
              <div>
                <h3 className={`${heading.cardTitle} text-xl`}>{step.title}</h3>
                <p className="mt-3 text-sm leading-7 text-fg-muted sm:text-base">{step.body}</p>
                <EditorialMoreLink more={step.more} />
              </div>
              <div className="col-start-2 border-l border-border pl-4 sm:col-start-auto">
                <p className="font-mono text-[0.62rem] tracking-[0.12em] text-signal uppercase">
                  Output
                </p>
                <p className="mt-2 text-sm leading-6 text-fg-muted">{step.output}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="border-y border-border bg-surface/55">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
          <EditorialSectionHeading
            title="See the evidence path"
            intro="Follow the source records through to the answer."
          />
          <div className="mt-10">
            <ProvenanceDiagram diagram={guide.diagram} />
          </div>
        </div>
      </section>

      {guideHasSourceCards(guide) ? (
        <section className="border-y border-border bg-surface/45">
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
            <EditorialSectionHeading
              title={GUIDE_SOURCE_SECTION_TITLE}
              intro={GUIDE_SOURCE_SECTION_INTRO}
            />
            <div className="mt-12 flex flex-wrap gap-px overflow-hidden rounded-md border border-border bg-border">
              {guide.boundaries.map((boundary) => (
                <section
                  key={boundary.provider}
                  className="min-w-full flex-1 basis-full bg-bg p-6 sm:min-w-[min(100%,20rem)] sm:basis-[min(100%,20rem)] sm:p-8"
                >
                  <div className="flex items-center justify-between gap-4">
                    <p className="font-mono text-[0.65rem] tracking-[0.12em] text-signal uppercase">
                      {boundary.provider}
                    </p>
                    <ShieldCheck aria-hidden="true" className="size-4 text-fg-dim" />
                  </div>
                  <h3 className={`${heading.cardTitle} mt-7 text-xl`}>{boundary.role}</h3>
                  <p className="mt-4 text-sm leading-7 text-fg-muted">{boundary.includes}</p>
                  <div className="mt-6 border-t border-border pt-5">
                    <p className="font-mono text-[0.62rem] tracking-[0.12em] text-fg-dim uppercase">
                      What to know
                    </p>
                    <p className="mt-2 text-sm leading-7">{boundary.boundary}</p>
                    <EditorialMoreLink more={boundary.more} />
                  </div>
                </section>
              ))}
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}
