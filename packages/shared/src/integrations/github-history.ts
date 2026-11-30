import { z } from 'zod';

export const GITHUB_HISTORY_RESOURCE = 'github.history';
export const DEFAULT_GITHUB_HISTORY_DAYS = 30;
export const githubHistoryDaysSchema = z.literal([0, 7, 30, 90, 365, 730]);
export const githubHistoryCursorSchema = z.object({
  days: githubHistoryDaysSchema,
  since: z.iso.datetime(),
});

export function supportsTeamHistory(provider: string): boolean {
  return ['github', 'slack', 'linear', 'monday', 'sentry', 'hubspot', 'notion'].includes(provider);
}

export function historyResource(provider: string): string {
  return provider + '.history';
}
