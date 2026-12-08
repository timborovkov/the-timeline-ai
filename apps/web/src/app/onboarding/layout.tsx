import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'Set up your team',
  description: 'Connect one internal project source and recover a decision with its evidence.',
};

export default function OnboardingLayout({ children }: { children: ReactNode }) {
  return children;
}
