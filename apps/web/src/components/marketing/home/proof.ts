import type { MarketingScreenshotSlot } from '@/components/marketing/screenshot-slot';

export const HOME_VOICE_SHOT = {
  file: '17-timeline-voice-dark.png',
  kicker: 'Voice notes',
  alt: 'A Telegram voice note on the timeline with its transcript and the original audio.',
  caption: 'Capture a voice note.',
  body: 'Keep the transcript and original audio together.',
} as const satisfies MarketingScreenshotSlot & { kicker: string; body: string };

export const HOME_TIMELINE_SHOT = {
  file: '11-timeline-dark.png',
  kicker: 'Shared work memory',
  alt: 'The Timeline with messages, notes, documents and code activity in order.',
  caption: 'Find what changed.',
  body: 'Search by person, project or source.',
} as const satisfies MarketingScreenshotSlot & { kicker: string; body: string };

export const HOME_ASK_SHOT = {
  file: '32-ask-handoff-dark.png',
  kicker: 'Answers',
  alt: 'Ask handoff brief with numbered citations and a source card.',
  caption: 'Check a handoff’s sources.',
  body: 'Open a citation to see the supporting message.',
} as const satisfies MarketingScreenshotSlot & { kicker: string; body: string };

export const HOME_CLIENT_SHOT = {
  file: '22-client-northstar-dark.png',
  kicker: 'Inside a company record',
  alt: 'Client record gathering open tasks, pending approvals, documents and related messages.',
  caption: 'Open the record and its history.',
  body: 'See related tasks, documents and pending changes.',
} as const satisfies MarketingScreenshotSlot & { kicker: string; body: string };

export const HOME_DIGEST_SHOT = {
  file: '33-digest-dark.png',
  kicker: 'Commitments and follow-ups',
  alt: 'Daily workspace update with highlights, status, follow-ups, new tasks and upcoming calendar.',
  caption: 'Catch up on the day.',
  body: 'Scan the highlights and open the work that needs attention.',
} as const satisfies MarketingScreenshotSlot & { kicker: string; body: string };

export const HOME_BOARD_SHOT = {
  file: '27-board-dealflow-dark.png',
  kicker: 'Boards',
  alt: 'A Timeline board of example work records grouped into columns.',
  caption: 'See the work on a board.',
  body: 'Open a card for its details and sources.',
} as const satisfies MarketingScreenshotSlot & { kicker: string; body: string };

export const HOME_PROOF_SHOTS = [
  HOME_VOICE_SHOT,
  HOME_TIMELINE_SHOT,
  HOME_ASK_SHOT,
  HOME_CLIENT_SHOT,
  HOME_BOARD_SHOT,
  HOME_DIGEST_SHOT,
] as const satisfies readonly (MarketingScreenshotSlot & { kicker: string; body: string })[];

export type HomeProofShot = (typeof HOME_PROOF_SHOTS)[number];
