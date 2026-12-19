import { statusTone } from '@/components/collections/collection-status-tone';
import { Badge } from '@/components/ui/badge';
import { statusLabel } from '@/lib/status-labels';
import { cn } from '@/lib/utils';

type BadgeTone = 'neutral' | 'attention' | 'danger';

/** Badges only distinguish danger and in-flight states; finished states stay quiet. */
function badgeTone(status: string): BadgeTone {
  const tone = statusTone(status);
  if (tone === 'danger') return 'danger';
  if (tone === 'progress' || tone === 'review') return 'attention';
  return 'neutral';
}

interface StatusBadgeProps {
  status: string;
  label?: string;
  tone?: BadgeTone;
  className?: string;
}

export function StatusBadge({
  status,
  label,
  tone = badgeTone(status),
  className,
}: StatusBadgeProps) {
  return (
    <Badge
      variant="outline"
      className={cn(
        'border-border bg-transparent font-sans text-fg-muted',
        tone === 'attention' && 'border-signal/40 bg-signal-soft text-fg',
        tone === 'danger' && 'border-danger/40 text-danger',
        className,
      )}
    >
      {label ?? statusLabel(status)}
    </Badge>
  );
}
