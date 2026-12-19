import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';
import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';
import { EditorialMoreLink } from '@/components/marketing/editorial-more-link';
import { PublicSection } from '@/components/marketing/kit/page-hero';

export function GuideMethodSections({ guide }: { guide: EditorialGuide }) {
  return (
    <PublicSection>
      <EditorialSectionHeading title={guide.workflowHeading} intro={guide.workflowIntro} />
      <ol className={styles.steps}>
        {guide.workflow.map((step) => (
          <li key={step.index} className={styles.workflowStep}>
            <span className={styles.workflowIndex}>{step.index}</span>
            <div>
              <h3 className={styles.stepTitle}>{step.title}</h3>
              <p className={styles.stepBody}>{step.body}</p>
              <EditorialMoreLink more={step.more} />
            </div>
          </li>
        ))}
      </ol>
    </PublicSection>
  );
}
