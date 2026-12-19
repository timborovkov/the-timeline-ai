import { CAPTURE_SURFACES } from '@/components/marketing/integrations/capture-surface-content';
import type { PublicCanonicalPath } from '@/lib/public-site/types';

const telegram = CAPTURE_SURFACES.find((surface) => surface.id === 'telegram');
if (!telegram) throw new Error('Telegram capture surface content is required');

export const TELEGRAM_PAGE = {
  route: '/integrations/telegram' as const satisfies PublicCanonicalPath,
  seoTitle: 'Telegram integration: shared memory from team conversations',
  seoDescription:
    'Capture selected Telegram group activity into shared work memory. Recover team decisions and voice-note context, with sources and access rules intact.',
  title: 'Keep the work beyond the chat.',
  summary:
    'Link a Telegram group or DM. Supported group activity adds to the team’s shared memory. Recover an internal decision or ask what changed without leaving the chat.',
  captured: telegram.captured,
  boundary: telegram.boundary,
  dailyUpdate:
    'Post the workspace daily update to a Telegram chat, or send it to each linked member by DM.',
  setupHref: telegram.setupHref,
  setupLabel: telegram.setupLabel,
  screenshot: {
    file: '17-timeline-voice-dark.png',
    alt: 'A Telegram voice memo on the timeline with its transcript and original audio.',
    caption:
      'A Telegram voice memo joins the work record with its transcript and the original audio, linked to its source.',
  },
} as const;
