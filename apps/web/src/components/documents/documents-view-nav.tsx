import Link from 'next/link';

import { cn } from '@/lib/utils';

const VIEWS = [
  { key: 'library', label: 'Library', href: '/app/documents' },
  { key: 'captured', label: 'Captured', href: '/app/documents/captured' },
] as const;

/** Library and Captured are two views of one Documents destination. */
export function DocumentsViewNav({ active }: { active: (typeof VIEWS)[number]['key'] }) {
  return (
    <nav data-slot="collection-tabs" aria-label="Document views" className="flex gap-1">
      {VIEWS.map((view) => {
        const current = view.key === active;
        return (
          <Link
            key={view.key}
            href={view.href}
            aria-current={current ? 'page' : undefined}
            className={cn(
              'rounded-t-sm px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal focus-visible:ring-offset-2',
              current
                ? 'border-b-2 border-signal font-medium text-fg'
                : 'text-fg-muted hover:bg-surface-2 hover:text-fg',
            )}
          >
            {view.label}
          </Link>
        );
      })}
    </nav>
  );
}
