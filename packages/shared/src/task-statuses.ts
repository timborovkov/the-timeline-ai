export const TASK_STATUS_COLUMNS = [
  'backlog',
  'open',
  'doing',
  'blocked',
  'done',
  'cancelled',
] as const;

/** Closed work statuses (lower-case). `canceled` is the US spelling some sources import. */
export const TASK_OPEN_STATUSES_EXCLUDED = ['done', 'cancelled', 'canceled', 'shipped'] as const;

const CANCELLED_STATUS_ALIASES = ['cancelled', 'canceled'] as const;

/** Store and display the British spelling; `canceled` is accepted as input. */
export function canonicalCancelledStatus(status: string): string {
  return status === 'canceled' ? 'cancelled' : status;
}

/** Expand `cancelled` so filters keep matching rows stored with either spelling. */
export function withCancelledStatusAliases(statuses: readonly string[]): string[] {
  return [
    ...new Set(
      statuses.flatMap((status) => (status === 'cancelled' ? CANCELLED_STATUS_ALIASES : [status])),
    ),
  ];
}

const TASK_STATUS_DISPLAY_ALIASES = {
  backlog: ['backlog', 'suggested', 'proposed'],
  open: ['open', 'todo'],
  doing: ['doing'],
  blocked: ['blocked'],
  done: ['done'],
  cancelled: ['cancelled'],
} satisfies Record<(typeof TASK_STATUS_COLUMNS)[number], readonly string[]>;

const TASK_STATUS_FILTER_ALIASES: Readonly<Record<string, readonly string[] | undefined>> = {
  ...TASK_STATUS_DISPLAY_ALIASES,
  cancelled: CANCELLED_STATUS_ALIASES,
};

const DISPLAY_STATUS_BY_ALIAS = new Map<string, string>(
  Object.entries(TASK_STATUS_DISPLAY_ALIASES).flatMap(([status, aliases]) =>
    aliases.map((alias) => [alias, status] as const),
  ),
);

/** Collapse source-specific and legacy task states into the board's user-facing workflow. */
export function taskDisplayStatus(status: string): string {
  return DISPLAY_STATUS_BY_ALIAS.get(status.trim().toLowerCase()) ?? status;
}

/** Expand a user-facing task filter so it continues to match legacy and imported rows. */
export function taskStatusFilterValues(statuses: readonly string[]): string[] {
  const values = new Set<string>();
  for (const status of statuses) {
    const normalized = status.trim().toLowerCase();
    const aliases = TASK_STATUS_FILTER_ALIASES[normalized];
    for (const value of aliases ?? [status]) values.add(value);
  }
  return [...values];
}
