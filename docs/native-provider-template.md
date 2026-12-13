# Native Provider Template

Use this when adding or reshaping a first-party native integration. The goal is
that a provider author fills in provider-specific API details while the route,
delivery persistence, queueing, budget pauses, status model, and recovery
behavior stay shared.

This template is intentionally stricter than "make a provider file." A new
provider is not ready until its policy, webhook posture, fallback sync path,
tests, docs, and live canary story are explicit.

For a new chat surface, a webhook-only source, or an optional board workflow on top of native capture, start with [integration surfaces](integration-surfaces.md#add-a-new-integration).

## 1. Decide The Provider Posture

Add the ID once to the [native provider contract](../packages/db/src/integration-providers.ts). The database enum, OAuth routes, tool validators and default rollout lists use this tuple. Then add its [descriptor](../packages/shared/src/integrations/provider-descriptors.ts): label, catalog copy and logo, authentication, application key and credential check, sync policy, and capability flags. Labels, the catalog, request budgets and worker policy all read it. Enable board imports separately when the provider implements a board workflow.

Choose these sync policy fields before writing route code:

| Field | Required decision |
| --- | --- |
| `reconciliationIntervalMs` | Slow fallback cadence. Webhooks are not a replacement for reconciliation. |
| `budgetScopes` | Provider quota scopes the worker checks before spending API calls. |
| `supportsTargetedSync` | Whether webhook work may enqueue `kind: 'targeted'`; otherwise it falls back to broad catch-up. |
| `webhookPayloadIsComplete` | Whether a delivery that yields no sync task is already handled; otherwise it triggers catch-up. |

Run `packages/shared/src/integrations/registry.test.ts` and
`provider-contracts.test.ts`. They check the descriptor against the adapter.

## 2. Implement The Provider Adapter

Create `packages/shared/src/integrations/providers/<provider>.ts` and export it
from `packages/shared/src/integrations/index.ts`.

Each adapter owns `syncSelectionPolicy`. Use `per_resource` recovery when
selections have independent cursors, `shared_cursor` when a shared feed must
cover every selection whenever any is due, and `all` when recovery always needs
the full selection set. `resolveTarget` must authorize ordinary resource targets
against selected resources, including any provider-specific parent/child
relationship. Webhook sentinels and shared-feed continuations retain their
integration-bound validation in the worker and provider. Keep leases,
checkpoints, and queue handoffs in the sync worker.

Skeleton:

```ts
import { exactTargetSelections } from '#src/integrations/selection-policy.js';
import { defineResourceAccess } from '#src/integrations/resource-access.js';
import type { IntegrationProvider, WebhookHandleResult } from '#src/integrations/types.js';

export const exampleProvider: IntegrationProvider = {
  id: 'example',
  syncSelectionPolicy: {
    recovery: 'per_resource',
    resolveTarget: exactTargetSelections,
  },

  async startOAuth({ redirectUri, state }) {
    return { authorizeUrl: buildAuthorizeUrl({ redirectUri, state }) };
  },

  async handleOAuthCallback({ code, redirectUri }) {
    const tokens = await exchangeCode({ code, redirectUri });
    return {
      externalAccountId: tokens.accountId,
      displayName: tokens.accountName,
      scopes: tokens.scopes,
      tokens,
      accessTokenExpiresAt: tokens.expiresAt,
    };
  },

  ...defineResourceAccess({
    async browseResources(identity, tokens, ctx) {
      const freshTokens = await ensureAccessToken(tokens, ctx);
      return listResources(freshTokens);
    },
  }),

  async backfill({ integration, tokens, selections, ctx }) {
    for (const selection of selections) {
      const cursor = await ctx.loadCursor(`${selection.kind}:${selection.externalId}`);
      const result = await syncSelection({ integration, tokens, selection, cursor, mode: 'backfill' });
      await ctx.writeEvents(result.events);
      await ctx.saveCursor(`${selection.kind}:${selection.externalId}`, result.cursor);
    }
  },

  async incrementalSync({ integration, tokens, selections, ctx, target }) {
    if (target?.resourceType === 'example.resource') {
      await syncOneResource({ integration, tokens, target, ctx });
      return;
    }
    for (const selection of selections) {
      const cursor = await ctx.loadCursor(`${selection.kind}:${selection.externalId}`);
      const result = await syncSelection({ integration, tokens, selection, cursor, mode: 'incremental' });
      await ctx.writeEvents(result.events);
      await ctx.saveCursor(`${selection.kind}:${selection.externalId}`, result.cursor);
    }
  },

  async handleWebhook({ integration, payload }): Promise<WebhookHandleResult> {
    const event = normalizePayload(payload);
    return {
      events: event ? [event] : [],
      syncTasks: event
        ? [
            {
              integrationId: integration.id,
              teamId: integration.teamId,
              triggeredBy: 'webhook',
              resourceType: 'example.resource',
              externalId: event.externalObjectId,
              reason: 'example_webhook',
            },
          ]
        : [],
    };
  },
};
```

Provider rules:

- Use stable provider-scoped `dedupKey` values for every event.
- When mapping provider-owned objects, include hard identity in `objectMap`
  metadata: provider id, provider-native external id, source URL, and context
  such as board, repository, project, organization, or account. Display titles
  help users read the object, but cleanup must not rely on title similarity to
  merge distinct provider records.
- Treat webhook payloads as untrusted. Do not trust routing fields until the
  route verifies the provider signature or token.
- Save cursors per resource/surface. A partial failure should not poison the
  whole integration when other resources succeeded.
- Throw `ProviderRateLimitError` when the provider gives retry metadata. Do not
  turn expected quota cooldowns into `needs_reconnect`.
- Refresh OAuth tokens through the shared `ctx.persistTokens()` path.
- Store secrets only through encrypted provider connections. Never add plaintext
  token columns.

## 3. Add Webhook Ingress

Every native provider accepts verified webhooks. Add a route under
`apps/web/src/app/api/webhooks/<provider>/route.ts`.

Route responsibilities:

1. Verify provider signature, token, or challenge before trusting payload
   routing fields.
2. Return provider-required challenge responses without writing events.
3. Persist accepted deliveries through `recordWebhookDeliveryTargets()`.
4. Enqueue `webhook-delivery` after persistence.
5. Return success for verified deliveries with no matching selected targets so
   providers do not retry forever.

The route should not write raw events directly. Direct event writes happen in
`webhook-delivery` after a delivery target is loaded and matched to an enabled
integration.

## 4. Add Provisioning Only When The Provider Owns It

When the provider lets Timeline create its subscriptions, implement both:

- `provisionWebhooks(input): Promise<WebhookSubscription[]>`
- `deprovisionWebhook(input): Promise<void>`

The shared scope persists active subscriptions and deprovisions stale ones. When
the provider creates subscriptions one at a time, call
`input.ctx?.persistWebhookSubscription(subscription)` immediately after each
successful provider-side create and before creating the next hook. Provider APIs
are not transactional with Timeline's database; persisting each created hook
prevents retries from creating duplicate provider webhooks after a later create
call fails.

Provider-managed provisioning should be best-effort from activation and
selection changes: if it fails, record `webhook_degraded` or `sync_error`
attention while keeping reconciliation alive.

For app-level or manual subscriptions, document the operator setup instead of pretending
Timeline can create provider subscriptions.

## 5. Add Tests

Minimum deterministic tests:

- Descriptor/adapter coherence in `registry.test.ts` and `provider-contracts.test.ts`.
- OAuth URL/callback token handling.
- Resource listing shape and token refresh persistence.
- Backfill/incremental cursor behavior.
- Webhook route verification: valid signature, invalid signature, duplicate
  delivery, no selected target, persistence failure.
- Provider `handleWebhook()` normalization and targeted sync hints.
- Provider-managed provisioning persists each successfully-created hook before a
  later create can fail.
- Worker behavior when a targeted task is returned:
  `supportsTargetedSync=true` enqueues targeted sync;
  `supportsTargetedSync=false` falls back to broad catch-up.
- Provider rate-limit parsing into `ProviderRateLimitError`.

Use the [validation policy and change-specific checks](testing/README.md#validation-policy)
for test selection and GitHub merge gates. Run focused tests for the provider
behaviors above. Verify live provider wiring with
`bun run canary:integrations -- --env-file=<env-file>` when the documented
credentials and environment are available.

## 6. Update Docs And Canary

Update:

- `.env.example` and `docs/railway.md` for required env vars.
- `docs/setup/integrations.md` for operator setup and webhook URLs.
- `docs/testing/README.md` for coverage state and remaining E2E gaps.
- `scripts/check-live-integrations.ts` when a live secret-safe probe is possible.

The canary should distinguish:

- `OK`: configured and probe succeeded.
- `WARN`: configured but provider rejected the probe.
- `SKIP`: missing optional provider credentials.
- strict mode may fail on `WARN` or `SKIP`, but the default canary should stay
  safe for local development.

## Done Criteria

A provider is ready for product use when:

- A user can connect it, select resources, backfill, and reconcile.
- Webhook delivery is durable before asynchronous processing.
- Missed webhook state can be recovered from reconciliation.
- Provider quota cooldowns pause work without looking like product failures.
- Deleting or unsharing selected resources stops future provider-side webhook
  work where Timeline controls provisioning.
- Tests prove team/resource isolation and duplicate delivery idempotency.

Resource browsing and selection validation are separate contracts.
`defineResourceAccess` validates flat catalogs against the complete list. A
hierarchical or paginated browser must supply `validateResourceSelections` that
resolves the proposed IDs independently of the currently visible browser page.
Both operations receive connection identity and persist refreshed tokens; neither
requires a fabricated integration lifecycle row.
