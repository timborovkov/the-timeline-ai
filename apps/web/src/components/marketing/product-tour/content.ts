import type { PublicCanonicalPath } from '@/lib/public-site';

export const PRODUCT_TOUR = {
  route: '/product-tour' as const satisfies PublicCanonicalPath,
  seoTitle: 'Product tour: prepare a project handoff',
  seoDescription:
    'Follow a Northstar project handoff: capture a changed plan, check the linked project and task, then ask for a brief with sources.',
  eyebrow: 'Product tour',
  title: 'Hand over the work, with its history.',
  summary:
    'You’re taking over the Northstar pilot. A customer’s delay changed the plan, and the team agreed to keep a fallback. Find what the next owner needs without asking everyone to reconstruct it.',
  closingTitle: 'Try it with one project.',
  closingBody:
    'Add the relevant conversations and documents, then ask what the next owner needs to know.',
  steps: [
    {
      index: '01',
      headline: 'Capture the changed plan.',
      caption:
        'Avery’s Telegram voice memo says to keep the CSV fallback until Elena confirms field mapping. The transcript stays beside the original audio.',
      file: '17-timeline-voice-dark.png',
      alt: 'Avery’s Northstar voice memo, with the CSV fallback decision, transcript and audio player.',
      reshoot: undefined,
      mobileFile: undefined,
    },
    {
      index: '02',
      headline: 'Open the project behind it.',
      caption:
        'The Northstar pilot brings the delayed confirmation, fallback and proposed review date together. Its linked task still shows blocked work, so a new plan does not look like completed delivery.',
      file: '23-project-northstar-dark.png',
      alt: 'Northstar pilot project with cited current context and a blocked validation task.',
      reshoot: undefined,
      mobileFile: '56-project-northstar-mobile.png',
    },
    {
      index: '03',
      headline: 'Check what needs following up.',
      caption:
        'Open the validation task to inspect its owner, status and supporting evidence. Eligible routine changes apply under workspace policy; changes that need a decision wait in Approvals.',
      file: '24-task-northstar-dark.png',
      alt: 'Northstar validation task with its blocked status, owner and source evidence.',
      reshoot: undefined,
      mobileFile: undefined,
    },
    {
      index: '04',
      headline: 'Ask for the handoff.',
      caption:
        'The brief connects the customer, current plan, commitments and open gap. Open the citation for Elena’s email to check why field mapping is delayed.',
      file: '32-ask-handoff-dark.png',
      alt: 'Northstar handoff answer with a source citation open on the customer’s field-mapping email.',
      reshoot: undefined,
      mobileFile: undefined,
    },
  ],
} as const;
