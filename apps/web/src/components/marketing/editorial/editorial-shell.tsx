import type { ReactNode } from 'react';

import type { PublicNavigationSection } from '@/components/public-navigation';
import { PublicShell } from '@/components/public-shell';

export function EditorialShell({
  children,
  currentSection = 'how-it-works',
  footerLabel = 'How Timeline works',
}: {
  children: ReactNode;
  currentSection?: PublicNavigationSection;
  footerLabel?: string;
}) {
  return (
    <PublicShell currentSection={currentSection} footerLabel={footerLabel}>
      {children}
    </PublicShell>
  );
}
