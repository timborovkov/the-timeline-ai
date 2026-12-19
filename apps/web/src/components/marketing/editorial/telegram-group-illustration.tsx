import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';
import kit from '@/components/marketing/kit/kit.module.css';
import { PublicSection } from '@/components/marketing/kit/page-hero';
import { cn } from '@/lib/utils';

type TelegramGroupIllustrationContent = Extract<
  EditorialGuide['illustration'],
  { kind: 'telegram-group' }
>;

export function TelegramGroupIllustration({
  illustration,
}: {
  illustration: TelegramGroupIllustrationContent;
}) {
  return (
    <PublicSection rule={false} aria-label="Worked example">
      <figure className="m-0">
        <div className={cn(kit.panel, kit.panelRaised, 'overflow-hidden')}>
          <div className="border-b border-border bg-bg px-5 py-4">
            <p className="text-sm font-semibold">{illustration.title}</p>
            <p className="mt-1 text-xs text-fg-muted">The Timeline bot · bound work group</p>
          </div>
          <ol className="grid gap-3 px-5 py-6">
            {illustration.messages.map((message) => (
              <li
                key={`${message.from}-${message.text}`}
                className={cn(
                  'max-w-[36rem] rounded-[10px] border px-4 py-3',
                  message.role === 'bot'
                    ? 'ml-auto border-border border-l-[3px] border-l-signal bg-surface'
                    : 'border-border bg-bg',
                )}
              >
                <p className="text-xs font-semibold text-fg-muted">{message.from}</p>
                <p className="mt-1.5 text-[0.9375rem] leading-6">{message.text}</p>
              </li>
            ))}
          </ol>
        </div>
        <figcaption className="mt-4 max-w-3xl text-sm leading-6 text-fg-muted">
          {illustration.caption}
        </figcaption>
      </figure>
    </PublicSection>
  );
}
