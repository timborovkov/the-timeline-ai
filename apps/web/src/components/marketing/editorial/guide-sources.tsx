import {
  guideSourceLogo,
  type GuideSource,
} from '@/components/marketing/editorial/guide-source-logo';
import { ProviderLogo } from '@/components/provider-logo';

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
