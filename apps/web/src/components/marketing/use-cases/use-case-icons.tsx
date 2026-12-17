import {
  ArrowRightLeft,
  Briefcase,
  GitCommitVertical,
  ListChecks,
  type LucideIcon,
  Newspaper,
  PhoneCall,
  Rocket,
  Users,
} from 'lucide-react';

import type { UseCaseContent } from '@/components/marketing/use-cases/content';

export const USE_CASE_ICONS: Record<UseCaseContent['slug'], LucideIcon> = {
  founders: Rocket,
  'consultancies-and-agencies': Briefcase,
  'product-and-team-leads': Users,
  'team-daily-log': Newspaper,
  'communication-trail': GitCommitVertical,
  'customer-context': PhoneCall,
  'task-board': ListChecks,
  'onboarding-and-repeat-questions': ArrowRightLeft,
};
