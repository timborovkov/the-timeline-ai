import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  CHAT_HANDOFF_MAX_AGE_MS,
  chatHandoffKey,
  consumeChatHandoffEntry,
  storeChatHandoff,
  storeChatContextHandoff,
  validateChatHandoffPrompt,
} from '@/lib/chat-handoff';
import { buildChatView } from '@/lib/chat-view';
import { dashboardContextSchema, parseStoredDashboardContext } from '@/lib/dashboard-chat-context';
function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => values.delete(key),
    setItem: (key: string, value: string) => values.set(key, value),
    values,
  };
}

describe('chat handoff', () => {
  it('stores a trimmed team-scoped prompt and consumes it once', () => {
    const storage = memoryStorage();
    storeChatHandoff(storage, 'team-a', '  What changed?  ', 1_000);
    expect(storage.values.has(chatHandoffKey('team-a'))).toBe(true);
    expect(consumeChatHandoffEntry(storage, 'team-a', 2_000)?.prompt ?? null).toBe('What changed?');
    expect(consumeChatHandoffEntry(storage, 'team-a', 2_000)?.prompt ?? null).toBeNull();
  });

  it('deletes and rejects stale or malformed handoffs', () => {
    const storage = memoryStorage();
    storeChatHandoff(storage, 'team-a', 'Old prompt', 1_000);
    expect(
      consumeChatHandoffEntry(storage, 'team-a', 1_000 + CHAT_HANDOFF_MAX_AGE_MS + 1)?.prompt ??
        null,
    ).toBeNull();
    expect(storage.values.has(chatHandoffKey('team-a'))).toBe(false);

    storage.setItem(chatHandoffKey('team-a'), '{bad json');
    expect(consumeChatHandoffEntry(storage, 'team-a', 2_000)?.prompt ?? null).toBeNull();
  });

  it('validates empty and oversized prompts', () => {
    expect(validateChatHandoffPrompt('   ')).toMatch(/Enter a question/);
    expect(validateChatHandoffPrompt('a'.repeat(4_001))).toMatch(/4,000/);
    expect(validateChatHandoffPrompt('What is blocked?')).toBeNull();
  });

  it('hands contextual Ask state off once without putting it in a URL', () => {
    const storage = memoryStorage();
    storeChatContextHandoff(
      storage,
      'team-a',
      {
        context: {
          pathname: '/app/objects/44444444-4444-4444-8444-444444444444',
          routeKind: 'object-detail',
          objectId: '44444444-4444-4444-8444-444444444444',
        },
        pinnedEntityId: '44444444-4444-4444-8444-444444444444',
        pinnedEntityName: 'Launch plan',
      },
      1_000,
    );
    expect(consumeChatHandoffEntry(storage, 'team-a', 2_000)).toMatchObject({
      context: {
        routeKind: 'object-detail',
        objectId: '44444444-4444-4444-8444-444444444444',
      },
      pinnedEntityId: '44444444-4444-4444-8444-444444444444',
      pinnedEntityName: 'Launch plan',
    });
    expect(consumeChatHandoffEntry(storage, 'team-a', 2_000)).toBeNull();
  });

  it('hands a dashboard context trail off without a prompt', () => {
    const storage = memoryStorage();
    storeChatContextHandoff(
      storage,
      'team-a',
      {
        context: { pathname: '/app/connections', routeKind: 'sources' },
        contextTrail: [
          { kind: 'page', href: '/app/connections', label: 'Connections' },
          {
            kind: 'object',
            href: '/app/objects/44444444-4444-4444-8444-444444444444',
            label: 'Project Atlas',
            objectId: '44444444-4444-4444-8444-444444444444',
          },
        ],
      },
      1_000,
    );
    expect(consumeChatHandoffEntry(storage, 'team-a', 2_000)).toMatchObject({
      contextTrail: [
        { kind: 'page', href: '/app/connections', label: 'Connections' },
        { kind: 'object', label: 'Project Atlas' },
      ],
    });
  });

  it('strips invalid dashboard context ids from a handoff', () => {
    const storage = memoryStorage();
    storeChatContextHandoff(
      storage,
      'team-a',
      {
        context: {
          pathname: '/app/objects/nope',
          routeKind: 'objects',
          objectId: 'not-a-uuid',
        },
        pinnedEntityId: 'also-bad',
        pinnedEntityName: 'Launch plan',
      },
      1_000,
    );
    const handoff = consumeChatHandoffEntry(storage, 'team-a', 2_000);
    expect(handoff).toMatchObject({
      context: { pathname: '/app/objects/nope', routeKind: 'objects' },
      pinnedEntityName: 'Launch plan',
    });
    expect(handoff?.context).not.toHaveProperty('objectId');
    expect(handoff?.pinnedEntityId).toBeUndefined();
  });
});

describe('dashboard chat context boundary', () => {
  it('keeps a page context valid through storage and strict request validation', () => {
    const { dashboardContext } = buildChatView({
      pathname: '/app/objects/11111111-1111-4111-8111-111111111111',
      searchParams: new URLSearchParams('tab=activity'),
    });
    const storage = memoryStorage();
    storeChatContextHandoff(storage, 'team-a', { context: dashboardContext }, 1_000);
    const restored = consumeChatHandoffEntry(storage, 'team-a', 2_000)?.context;
    expect(dashboardContextSchema.parse(restored)).toEqual(dashboardContext);
  });

  it('retains tolerant storage recovery without weakening the request boundary', () => {
    const stored = { pathname: '/app', routeKind: 'home', objectId: 'invalid', unexpected: true };
    expect(dashboardContextSchema.safeParse(stored).success).toBe(false);
    expect(parseStoredDashboardContext(stored)).toEqual({ pathname: '/app', routeKind: 'home' });
    const long = { pathname: '/app', routeKind: 'x'.repeat(100) };
    expect(dashboardContextSchema.safeParse(long).success).toBe(false);
    expect(parseStoredDashboardContext(long)?.routeKind).toHaveLength(80);
  });
});
