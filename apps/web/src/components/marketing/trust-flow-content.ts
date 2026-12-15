export const TRUST_FLOW_STEPS = [
  {
    index: '01',
    title: 'Evidence arrives',
    detail: 'A message, call, file or change from a source you connected.',
  },
  {
    index: '02',
    title: 'Original stays intact',
    detail: 'The captured source is kept as it was received.',
  },
  {
    index: '03',
    title: 'Access is checked',
    detail: 'Team and per-event visibility decide what an answer may use.',
  },
  {
    index: '04',
    title: 'Changes stay traceable',
    detail: 'Applied changes show in history. The rest wait for review.',
  },
] as const;

export const TRUST_FLOW_CHIPS = [
  'Immutable raw evidence',
  'Team isolation',
  'Per-event privacy',
  'Inspectable citations',
  'Evidence-linked changes',
] as const;
