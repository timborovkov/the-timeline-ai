import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';

export type GuideSource = EditorialGuide['nativeConnectors'][number];

const SOURCE_LOGOS: Record<GuideSource, string> = {
  GitHub: 'github',
  'Google Drive': 'google-drive',
  Granola: 'granola',
  Linear: 'linear',
  'Monday.com': 'monday',
  Sentry: 'sentry',
  Slack: 'slack',
  Telegram: 'telegram',
};

export function guideSourceLogo(source: GuideSource): string {
  return `/connectors/${SOURCE_LOGOS[source]}.svg`;
}
