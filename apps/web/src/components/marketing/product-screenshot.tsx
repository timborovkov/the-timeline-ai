import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type {
  MarketingScreenshotCallout,
  MarketingScreenshotFrame,
  MarketingScreenshotSlot,
} from '@/components/marketing/screenshot-slot';
import { marketingScreenshotVariants } from '@/components/marketing/screenshot-slot';
import { ThemedScreenshotImage } from '@/components/marketing/themed-screenshot-image';
import { cn } from '@/lib/utils';

const PUBLIC_ROOTS = [
  join(process.cwd(), 'public'),
  join(process.cwd(), 'apps/web/public'),
] as const;

const revisions = new Map<string, { modified: number; size: number; hash: string }>();

function marketingScreenshotRevision(file: string): string | undefined {
  const path = PUBLIC_ROOTS.map((root) => join(root, 'marketing/screenshots', file)).find(
    existsSync,
  );
  if (!path) return undefined;
  const { mtimeMs, size } = statSync(path);
  const cached = revisions.get(path);
  if (cached?.modified === mtimeMs && cached.size === size) return cached.hash;
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 12);
  revisions.set(path, { modified: mtimeMs, size, hash });
  return hash;
}

export function MarketingProductScreenshot({
  file,
  alt,
  caption,
  reshoot,
  priority = false,
  frame = 'landscape',
  callouts,
  chrome = 'full',
  sizes,
}: {
  file: string;
  alt: string;
  caption: string;
  reshoot?: string;
  priority?: boolean;
  frame?: MarketingScreenshotFrame;
  callouts?: readonly MarketingScreenshotCallout[];
  chrome?: 'full' | 'media';
  sizes?: string;
}) {
  const variants = marketingScreenshotVariants(file);
  const light = marketingScreenshotRevision(variants.light);
  const dark = marketingScreenshotRevision(variants.dark);
  const present = Boolean(light && dark);
  const portrait = frame === 'portrait';

  return (
    <figure
      className="overflow-hidden rounded-[14px] border border-border bg-surface"
      data-screenshot-file={file}
      data-screenshot-frame={frame}
      data-screenshot-present={present ? 'true' : 'false'}
    >
      <div
        className={cn(
          'relative bg-surface-2',
          portrait ? 'mx-auto aspect-[390/844] w-full max-w-sm' : 'aspect-[16/10]',
        )}
      >
        {light && dark ? (
          <>
            <div
              data-screenshot-pending
              aria-hidden="true"
              className="absolute inset-0 grid place-items-center px-6 text-center"
            >
              <p className="text-xs text-fg-muted">Loading screenshot</p>
            </div>
            <ThemedScreenshotImage
              file={file}
              alt={alt}
              portrait={portrait}
              priority={priority}
              sizes={sizes}
              revisions={{ light, dark }}
            />
          </>
        ) : (
          <div
            role="img"
            aria-label={`${alt}. Screenshot placeholder for ${file}.`}
            className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
          >
            <p className="font-mono text-[0.65rem] tracking-[0.14em] text-signal uppercase">
              Screenshot placeholder
            </p>
            <p className="max-w-xl font-mono text-sm text-fg">{file}</p>
            <p className="max-w-lg text-sm leading-6 text-fg-muted">
              Drop the named file into{' '}
              <code className="font-mono text-xs">apps/web/public/marketing/screenshots</code> to
              swap this slot. Reshoot after the citation redesign and seed update.
            </p>
            {reshoot ? <p className="max-w-lg text-xs leading-5 text-fg-dim">{reshoot}</p> : null}
          </div>
        )}
      </div>
      {chrome === 'full' && callouts && callouts.length > 0 ? (
        <ol
          className="grid gap-4 border-t border-border px-5 py-4 sm:grid-cols-3 sm:px-6"
          data-screenshot-callouts
        >
          {callouts.map((callout) => (
            <li key={callout.label} className="min-w-0">
              <p className="text-sm font-medium text-fg">{callout.label}</p>
              <p className="mt-2 text-sm leading-6 text-fg">{callout.detail}</p>
            </li>
          ))}
        </ol>
      ) : null}
      {chrome === 'full' ? (
        <figcaption className="space-y-2 border-t border-border px-5 py-4 sm:px-6">
          <p className="text-sm leading-6 text-fg-muted">{caption}</p>
        </figcaption>
      ) : null}
    </figure>
  );
}

export function MarketingScreenshotBlock({
  shots,
  priorityFirst = false,
}: {
  shots: readonly MarketingScreenshotSlot[];
  priorityFirst?: boolean;
}) {
  if (shots.length === 0) return null;
  return (
    <div className="grid gap-6">
      {shots.map((shot, index) => (
        <MarketingProductScreenshot
          key={shot.file}
          file={shot.file}
          alt={shot.alt}
          caption={shot.caption}
          reshoot={shot.reshoot}
          frame={shot.frame}
          callouts={shot.callouts}
          priority={priorityFirst && index < 2}
        />
      ))}
    </div>
  );
}
