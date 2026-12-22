import { withTeam } from '@timeline/shared/team-scope';
import { cache } from 'react';

import { db } from '@/lib/db';

/**
 * The billing summary for one team, user and billing-manager flag, read once per request:
 * the app shell and Home both render it. React's `cache` is request-scoped on the server,
 * so a result is never reused by another request or user.
 */
export const getRequestBillingSummary = cache(
  (teamId: string, userId: string, canManageBilling: boolean) =>
    withTeam(db, teamId, userId).billing.getDashboardSummary({ canManageBilling }),
);

export type RequestBillingSummary = Awaited<ReturnType<typeof getRequestBillingSummary>>;
