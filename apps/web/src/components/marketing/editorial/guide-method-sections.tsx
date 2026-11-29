import { ShieldCheck } from 'lucide-react';

import type { EditorialGuide } from '@/components/marketing/editorial/content';
import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { ProvenanceDiagram } from '@/components/marketing/editorial/provenance-diagram';
import { EditorialMoreLink } from '@/components/marketing/editorial-more-link';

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
                <h3 className="text-xl font-semibold tracking-[-0.025em]">{step.title}</h3>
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

      <section className="border-y border-border bg-surface/45">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
          <EditorialSectionHeading
            title="What each source contributes"
            intro="Each source contributes a different part of the answer. Timeline keeps those roles distinct instead of flattening everything into one activity feed."
          />
          <div
            className={`mt-12 grid gap-px overflow-hidden rounded-md border border-border bg-border ${guide.boundaries.length === 2 ? 'lg:grid-cols-2' : 'lg:grid-cols-3'}`}
          >
            {guide.boundaries.map((boundary) => (
              <section key={boundary.provider} className="bg-bg p-6 sm:p-8">
                <div className="flex items-center justify-between gap-4">
                  <p className="font-mono text-[0.65rem] tracking-[0.12em] text-signal uppercase">
                    {boundary.provider}
                  </p>
                  <ShieldCheck aria-hidden="true" className="size-4 text-fg-dim" />
                </div>
                <h3 className="mt-7 text-xl font-semibold tracking-[-0.025em]">{boundary.role}</h3>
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
    </>
  );
}
