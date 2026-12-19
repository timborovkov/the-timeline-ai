import {
  capturePostHogPersonlessSurfaceRequest,
  capturePostHogProductEvent,
  posthogServerConfig,
  type AnalyticsActor,
  type AppSurface,
  type ProductEventName,
  type ProductEventPayloads,
  type PublicSurface,
} from '@timeline/shared/analytics/posthog-node';
import { after } from 'next/server';

export async function trackProductEvent<Name extends ProductEventName>(
  actor: AnalyticsActor,
  event: Name,
  properties: ProductEventPayloads[Name],
): Promise<void> {
  await capturePostHogProductEvent(posthogServerConfig(), actor, event, properties);
}

export function trackProductEventBestEffort<Name extends ProductEventName>(
  actor: AnalyticsActor,
  event: Name,
  properties: ProductEventPayloads[Name],
): void {
  const capture = trackProductEvent(actor, event, properties).catch(() => undefined);
  try {
    after(capture);
  } catch {
    // Workers and tests may call the shared helper outside a Next.js request.
    // The already-started, failure-swallowing capture remains best effort there.
  }
}

export function capturePersonlessSurfaceRequest(
  stream: 'public',
  surface: PublicSurface,
): Promise<void>;
export function capturePersonlessSurfaceRequest(stream: 'app', surface: AppSurface): Promise<void>;
export function capturePersonlessSurfaceRequest(
  stream: 'public' | 'app',
  surface: PublicSurface | AppSurface,
): Promise<void> {
  return stream === 'public'
    ? capturePostHogPersonlessSurfaceRequest(
        posthogServerConfig(),
        'public',
        surface as PublicSurface,
      )
    : capturePostHogPersonlessSurfaceRequest(posthogServerConfig(), 'app', surface as AppSurface);
}
