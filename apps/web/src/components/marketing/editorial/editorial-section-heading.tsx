import heading from '@/components/marketing/public-heading.module.css';
import { cn } from '@/lib/utils';

export function EditorialSectionHeading({ title, intro }: { title: string; intro?: string }) {
  return (
    <div className="min-w-0">
      <h2 className={cn(heading.h2, 'text-2xl sm:text-3xl lg:text-4xl')}>{title}</h2>
      {intro ? (
        <p className="mt-4 max-w-[68ch] text-base leading-7 text-fg-muted sm:text-lg">{intro}</p>
      ) : null}
    </div>
  );
}
