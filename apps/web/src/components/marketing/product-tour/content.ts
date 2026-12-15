import type { PublicCanonicalPath } from '@/lib/public-site/types';

export const PRODUCT_TOUR = {
  route: '/product-tour' as const satisfies PublicCanonicalPath,
  seoTitle: 'Product tour: shared work memory in practice',
  seoDescription:
    'Follow a Northstar project handoff: capture a changed plan, check the linked project and task, then ask for a brief with sources.',
  eyebrow: 'Product tour',
  title: 'Continue the work with its decisions and history.',
  summary:
    'You’re taking over the Northstar pilot. Recover the team’s fallback decision, open the linked project and its blocked task, then ask for a handoff. The sources explain why the plan changed.',
  mapTitle: 'The Northstar handoff',
  walkthroughTitle: 'One project, four views.',
  walkthroughBody:
    'The screenshots follow Northstar in our demo workspace. Start with the source, inspect the connected work, then check the handoff against its evidence.',
  closingTitle: 'Try it with one project.',
  closingBody:
    'Start with one internal decision and its source. Ask why it was made and what remains open, then inspect the evidence. Connected agents can retrieve that same memory.',
  steps: [
    {
      index: '01',
      view: 'Timeline',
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
      view: 'Project',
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
      view: 'Task',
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
      view: 'Ask',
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
