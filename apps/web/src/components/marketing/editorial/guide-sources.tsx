import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';
import { ProviderLogo } from '@/components/provider-logo';

type GuideSource = EditorialGuide['nativeConnectors'][number];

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

/** The tools a guide draws on, as marks with a readable list for assistive technology. */
export function GuideSourceLogos({ sources }: { sources: readonly GuideSource[] }) {
  return (
    <p className="flex items-center gap-1.5">
      <span className="sr-only">Uses {sources.join(', ')}</span>
      {sources.map((source) => (
        <ProviderLogo key={source} src={guideSourceLogo(source)} size="sm" title={source} />
      ))}
    </p>
  );
}
