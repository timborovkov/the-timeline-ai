import type { EditorialGuide } from '@/components/marketing/editorial/content';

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
    <figure className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
      <div className="overflow-hidden rounded-md border border-border bg-surface">
        <p className="border-b border-border px-5 py-3 font-mono text-[0.62rem] tracking-[0.14em] text-signal uppercase">
          Illustrative · not a live Telegram screenshot
        </p>
        <div className="border-b border-border bg-bg px-5 py-4">
          <p className="text-sm font-semibold tracking-[-0.02em]">{illustration.title}</p>
          <p className="mt-1 text-xs text-fg-muted">The Timeline bot · bound work group</p>
        </div>
        <ol className="grid gap-4 px-5 py-6">
          {illustration.messages.map((message) => (
            <li
              key={`${message.from}-${message.text}`}
              className={`max-w-[36rem] rounded-md border px-4 py-3 ${
                message.role === 'bot'
                  ? 'ml-auto border-signal/30 bg-signal/10'
                  : 'border-border bg-bg'
              }`}
            >
              <p className="font-mono text-[0.62rem] tracking-[0.12em] text-fg-dim uppercase">
                {message.from}
              </p>
              <p className="mt-2 text-sm leading-6">{message.text}</p>
            </li>
          ))}
        </ol>
      </div>
      <figcaption className="mt-4 max-w-3xl text-sm leading-6 text-fg-muted">
        {illustration.caption}
      </figcaption>
    </figure>
  );
}
