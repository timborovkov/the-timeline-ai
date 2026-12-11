import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';
import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';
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
              className={`${styles.workflowStep} grid grid-cols-[2rem_minmax(0,1fr)] gap-5 sm:gap-7`}
            >
              <span className={`${styles.workflowIndex} font-mono text-[0.62rem]`}>
                {step.index}
              </span>
              <div>
                <h3 className={`${heading.cardTitle} text-xl`}>{step.title}</h3>
                <p className="mt-3 text-sm leading-7 text-fg-muted sm:text-base">{step.body}</p>
                <EditorialMoreLink more={step.more} />
              </div>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}
