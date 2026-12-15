import type { MarketingScreenshotSlot } from '@/components/marketing/screenshot-slot';

type HomeProofContent = MarketingScreenshotSlot & {
  kicker: string;
  body: readonly [context: string, nextStep: string];
};

export const HOME_VOICE_SHOT = {
  file: '17-timeline-voice-dark.png',
  kicker: 'Voice notes',
  alt: 'A Telegram voice note on the timeline with its transcript and the original audio.',
  caption: 'Keep the context from a voice note.',
  body: [
    'Capture a decision or next step in Telegram. Timeline keeps the transcript beside the original audio.',
    'Read the transcript to catch up, or play the note when the exact wording matters.',
  ],
} as const satisfies HomeProofContent;

export const HOME_TIMELINE_SHOT = {
  file: '11-timeline-dark.png',
  kicker: 'Timeline',
  alt: 'The Timeline with messages, notes, documents and code activity in order.',
  caption: 'See what changed across your tools.',
  body: [
    'Captured discussions, document updates and code activity appear in order, with timestamps and sources attached.',
    'Search by person, project or source. Open an entry to see who contributed and trace it back to the original.',
  ],
} as const satisfies HomeProofContent;

export const HOME_ASK_SHOT = {
  file: '32-ask-handoff-dark.png',
  kicker: 'Answers',
  alt: 'Ask handoff brief with numbered citations and a source card.',
  caption: 'Get a handoff you can verify.',
  body: [
    'Ask for a project’s current plan, commitments and open questions. This Northstar brief includes the fallback decision and the blocker the next owner needs to resolve.',
    'Open a numbered citation to check the source.',
  ],
} as const satisfies HomeProofContent;

export const HOME_CLIENT_SHOT = {
  file: '22-client-northstar-dark.png',
  kicker: 'Company record',
  alt: 'Client record gathering open tasks, pending approvals, documents and related messages.',
  caption: 'See the work around a company.',
  body: [
    'The Northstar record gathers related tasks, documents and conversations, with pending changes visible alongside them.',
    'Open a task to see what’s next, or check the record history to understand why the plan changed.',
  ],
} as const satisfies HomeProofContent;

export const HOME_DIGEST_SHOT = {
  file: '33-digest-dark.png',
  kicker: 'Daily update',
  alt: 'Daily workspace update with highlights, status, follow-ups, new tasks and upcoming calendar.',
  caption: 'Catch up and see what needs attention.',
  body: [
    'The daily update groups highlights, current status and follow-ups. Here, it flags that Northstar’s field mapping still needs confirmation.',
    'Open the linked tasks and calendar items for the details.',
  ],
} as const satisfies HomeProofContent;

export const HOME_BOARD_SHOT = {
  file: '27-board-dealflow-dark.png',
  kicker: 'Boards',
  alt: 'A Timeline board of example work records grouped into columns.',
  caption: 'See where each deal stands.',
  body: [
    'This pipeline groups deals by stage, from qualified through scoping and proposal.',
    'Open a card to check its details and follow the activity behind it.',
  ],
} as const satisfies HomeProofContent;

/** In the order the homepage showcase presents them. */
export const HOME_PROOF_SHOTS = [
  HOME_TIMELINE_SHOT,
  HOME_ASK_SHOT,
  HOME_DIGEST_SHOT,
  HOME_VOICE_SHOT,
  HOME_BOARD_SHOT,
  HOME_CLIENT_SHOT,
] as const satisfies readonly HomeProofContent[];

export type HomeProofShot = (typeof HOME_PROOF_SHOTS)[number];
