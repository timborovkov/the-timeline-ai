import { Badge } from '@/components/ui/badge';

interface ConnectionHealthNoticesProps {
  blockingAttentionCount: number;
  webhookDegradedCount: number;
  recoveryHint: string;
}

export function ConnectionHealthNotices({
  blockingAttentionCount,
  webhookDegradedCount,
  recoveryHint,
}: ConnectionHealthNoticesProps) {
  if (!blockingAttentionCount && !webhookDegradedCount) return null;

  return (
    <div className="space-y-2 text-sm text-fg-muted">
      {blockingAttentionCount > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge variant="outline" className="border-danger/25 bg-danger/5 text-danger">
            {blockingAttentionCount} {blockingAttentionCount === 1 ? 'issue needs' : 'issues need'}{' '}
            attention
          </Badge>
          <span>{recoveryHint}</span>
        </div>
      )}
      {webhookDegradedCount > 0 && (
        <output className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="rounded-sm bg-surface-2 px-2 py-0.5 text-xs font-medium">
            {webhookDegradedCount} degraded webhook{' '}
            {webhookDegradedCount === 1 ? 'subscription' : 'subscriptions'}
          </span>
          <span>Reconciliation continues while webhook delivery is repaired.</span>
        </output>
      )}
    </div>
  );
}
