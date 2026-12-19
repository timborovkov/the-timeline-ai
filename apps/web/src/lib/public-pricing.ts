import {
  FREE_ALLOWANCES,
  FREE_MONTHLY_USAGE_CENTS,
  OVERAGE_RATES,
  TEAM_MONTHLY_SEAT_CENTS,
  TEAM_MONTHLY_USAGE_PER_SEAT_CENTS,
  formatUsdFromCents,
} from '@timeline/shared/billing/catalog';

const NUMBER_WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];

function numberWord(value: number): string {
  const word = NUMBER_WORDS[value];
  if (!word) throw new Error(`No public copy word for ${value}`);
  return word;
}

const SAMPLE_CAPTURE_MINUTES = 30;

/** Public pricing claims formatted from the billing catalog, so copy follows billing changes. */
export const PUBLIC_PRICING = {
  freeMembers: FREE_ALLOWANCES.activeMembers,
  freeMembersWord: numberWord(FREE_ALLOWANCES.activeMembers),
  freePrice: formatUsdFromCents(0),
  teamSeatPrice: formatUsdFromCents(TEAM_MONTHLY_SEAT_CENTS),
  freeIncludedUsage: formatUsdFromCents(FREE_MONTHLY_USAGE_CENTS),
  teamIncludedUsagePerSeat: formatUsdFromCents(TEAM_MONTHLY_USAGE_PER_SEAT_CENTS),
  aiCostMultiplierWord: `${numberWord(OVERAGE_RATES.aiCustomerMultiplier)} times`,
  meetingBotPerMinute: formatUsdFromCents(OVERAGE_RATES.recallCentsPerMinute),
  meetingBotPerMinuteWords: `${numberWord(OVERAGE_RATES.recallCentsPerMinute)} cents`,
  sampleCaptureMinutes: SAMPLE_CAPTURE_MINUTES,
  sampleCaptureCost: formatUsdFromCents(
    SAMPLE_CAPTURE_MINUTES * OVERAGE_RATES.recallCentsPerMinute,
  ),
} as const;

export const FREE_PLAN_SHORT_CLAIM = `Free for up to ${PUBLIC_PRICING.freeMembers} members`;
