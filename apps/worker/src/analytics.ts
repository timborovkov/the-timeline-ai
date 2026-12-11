import {
  captureConfiguredProductEvent,
  type AnalyticsActor,
  type ProductEventName,
  type ProductEventPayloads,
} from '@timeline/shared/analytics/posthog-node';

export function trackProductEventBestEffort<Name extends ProductEventName>(
  actor: AnalyticsActor,
  event: Name,
  properties: ProductEventPayloads[Name],
): void {
  void captureConfiguredProductEvent(actor, event, properties);
}
