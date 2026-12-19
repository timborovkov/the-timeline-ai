import { Clock, Eye, FileText } from 'lucide-react';

import page from '@/components/marketing/product-pages.module.css';

const PRESERVED = [
  { term: 'Content', detail: 'Kept as received', icon: FileText },
  { term: 'Time', detail: 'Placed on one chronology', icon: Clock },
  { term: 'Visibility', detail: 'Carried into every answer', icon: Eye },
] as const;

export function PreservesStrip() {
  return (
    <aside aria-labelledby="preserves-title" data-preserves-strip className={page.preserves}>
      <h3 id="preserves-title" className={page.preservesTitle}>
        What Timeline preserves
      </h3>
      <dl>
        {PRESERVED.map((item) => (
          <div key={item.term}>
            <item.icon aria-hidden="true" size={18} />
            <dt>{item.term}</dt>
            <dd>{item.detail}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}
