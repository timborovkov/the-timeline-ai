export const NATIVE_PROVIDER_IDS = [
  'google_drive',
  'linear',
  'github',
  'monday',
  'slack',
  'sentry',
  'hubspot',
  'notion',
  'granola',
] as const;

export type NativeProviderId = (typeof NATIVE_PROVIDER_IDS)[number];

export function isNativeProviderId(provider: string): provider is NativeProviderId {
  return (NATIVE_PROVIDER_IDS as readonly string[]).includes(provider);
}

const boardImports = {
  github: { flow: 'repository', selection: 'github.repo', sourceUrl: 'https://github.com/' },
  linear: { flow: 'issues', selection: 'linear.team', sourceUrl: 'https://linear.app/' },
  hubspot: {
    flow: 'pipeline',
    selection: 'hubspot.pipeline',
    sourceUrl: 'https://app.hubspot.com/',
  },
} as const satisfies Partial<
  Record<
    NativeProviderId,
    {
      flow: 'repository' | 'issues' | 'pipeline';
      selection: string;
      sourceUrl: string;
    }
  >
>;
export type BoardImportProvider = keyof typeof boardImports;
export const BOARD_IMPORT_PROVIDERS = Object.keys(boardImports) as BoardImportProvider[];
export function isBoardImportProvider(id: string): id is BoardImportProvider {
  return Object.hasOwn(boardImports, id);
}
export function boardImportDefinition(id: string) {
  return isBoardImportProvider(id) ? boardImports[id] : undefined;
}
