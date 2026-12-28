export const queryKeys = {
  timeline: (filters: Record<string, string | null | undefined>, timezone?: string) =>
    timezone ? (['timeline', filters, timezone] as const) : (['timeline', filters] as const),
  timelineMomentEvents: (momentId: string) => ['timeline', 'moment-events', momentId] as const,
  objectSection: (objectId: string, section: string) => ['object', objectId, section] as const,
  objectOlderNotes: (objectId: string, cursor: string | null) =>
    ['object', objectId, 'older-notes', cursor] as const,
  objectSearch: (query: string, excludeId: string) =>
    ['objects', 'search', query, excludeId] as const,
  documentList: (folderId: string | null) => ['documents', 'list', folderId] as const,
  documentSearch: (query: string, filters: Record<string, string | null | undefined>) =>
    ['documents', 'search', query, filters] as const,
  providerConnectionResourcesPrefix: (connectionId: string) =>
    ['provider-connections', connectionId, 'resources'] as const,
  providerConnectionResources: (
    connectionId: string,
    browse?: { parentId?: string; query?: string },
  ) =>
    [
      'provider-connections',
      connectionId,
      'resources',
      browse?.parentId ?? '',
      browse?.query ?? '',
    ] as const,
  globalSearch: (query: string, filters: Record<string, unknown>) =>
    ['global-search', query, filters] as const,
  jobDashboard: () => ['jobs', 'dashboard'] as const,
  finishedJobs: () => ['jobs', 'finished'] as const,
  onboarding: () => ['onboarding', 'checklist'] as const,
};
