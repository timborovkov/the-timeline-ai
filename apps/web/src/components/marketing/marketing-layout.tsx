import type { ReactNode } from 'react';

import styles from '@/components/marketing/public-page.module.css';
import { cn } from '@/lib/utils';

export function MarketingContainer({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-marketing-container
      className={cn('mx-auto w-full min-w-0 max-w-6xl px-4 sm:px-6', styles.container, className)}
    >
      {children}
    </div>
  );
}
