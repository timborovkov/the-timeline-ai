import type { Db } from '@timeline/db';

import { BILLING_SYSTEM_USER_ID } from '#src/billing/context.js';
import { createPolarBillingProvider } from '#src/billing/polar.js';
import { createBillingScope } from '#src/billing/scope.js';
import {
  guardOperatorScope,
  guardTeamAccess,
  operatorDatabase,
} from '#src/platform-admin/runtime.js';
import { WORKSPACE_OPERATOR_POLICY } from '#src/platform-admin/workspace-policy.js';

/** Billing operations for trusted workers and webhooks, guarded like `withTeam(..., { skipMembershipCheck: true }).billing`. */
export function systemBillingScope(db: Db, teamId: string) {
  const userId = BILLING_SYSTEM_USER_ID;
  const scopedDb = operatorDatabase(db);
  const provider = createPolarBillingProvider() ?? undefined;
  const billing = createBillingScope({
    db: scopedDb,
    teamId,
    userId,
    async ensureMember() {
      await guardTeamAccess(scopedDb, teamId, userId, true);
      return 'member';
    },
    ...(provider ? { provider } : {}),
  });
  return guardOperatorScope(
    scopedDb,
    teamId,
    userId,
    { billing },
    WORKSPACE_OPERATOR_POLICY,
    '',
    true,
  ).billing;
}
