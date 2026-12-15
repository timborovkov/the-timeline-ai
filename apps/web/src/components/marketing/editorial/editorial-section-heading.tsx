import { kit } from '@/components/marketing/kit/page-hero';

export function EditorialSectionHeading({ title, intro }: { title: string; intro?: string }) {
  return (
    <div className={kit.sectionHeading}>
      <h2 className={kit.sectionTitle}>{title}</h2>
      {intro ? <p className={kit.sectionLede}>{intro}</p> : null}
    </div>
  );
}
