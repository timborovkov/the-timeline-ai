import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  HUBSPOT_COMPANY_PROPERTIES,
  HUBSPOT_DEAL_PROPERTIES,
  HUBSPOT_SCOPES,
} from '#src/integrations/providers/hubspot.js';

const appDir = join(import.meta.dir, '../../../../../integrations/hubspot/src/app');

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(join(appDir, path), 'utf8')) as T;
}

interface CrmSubscription {
  subscriptionType: string;
  objectType: string;
  propertyName?: string;
}

function propertySubscriptions(subscriptions: CrmSubscription[], objectType: string): string[] {
  return subscriptions
    .filter((s) => s.subscriptionType === 'object.propertyChange' && s.objectType === objectType)
    .map((s) => s.propertyName ?? '')
    .sort();
}

describe('HubSpot app project manifest', () => {
  it('requests exactly the scopes the adapter requires', () => {
    const app = readJson<{ config: { auth: { requiredScopes: string[] } } }>('app-hsmeta.json');
    expect([...app.config.auth.requiredScopes].sort()).toEqual([...HUBSPOT_SCOPES].sort());
  });

  it('subscribes to changes in the properties the adapter reads', () => {
    const webhooks = readJson<{ config: { subscriptions: { crmObjects: CrmSubscription[] } } }>(
      'webhooks/webhooks-hsmeta.json',
    );
    const subscriptions = webhooks.config.subscriptions.crmObjects;
    expect(propertySubscriptions(subscriptions, 'deal')).toEqual(
      [...HUBSPOT_DEAL_PROPERTIES].sort(),
    );
    for (const property of propertySubscriptions(subscriptions, 'company')) {
      expect(HUBSPOT_COMPANY_PROPERTIES).toContain(property);
    }
  });
});
