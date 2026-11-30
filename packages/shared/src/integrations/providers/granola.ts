import { createHash } from 'node:crypto';

import { z } from 'zod';

import { validatePublicUrl } from '#src/http/public-url.js';
import {
  GranolaHttpError,
  getGranolaNote,
  getGranolaTranscript,
  granolaNoteList,
  granolaParse,
  granolaRequest,
  listGranolaFolders,
  type GranolaFolder,
  type GranolaNote,
} from '#src/integrations/granola-api.js';
import {
  provisionGranolaWebhooks,
  deprovisionGranolaWebhook,
} from '#src/integrations/granola-webhooks.js';
import { defineResourceAccess } from '#src/integrations/resource-access.js';
import type {
  ApiKeyIntegrationProvider,
  IntegrationEvent,
  IntegrationRow,
  SyncContext,
  SyncSelection,
  SyncTarget,
  SyncContinuation,
  SyncPartialFailure,
} from '#src/integrations/types.js';

const FULL_INVENTORY_MS = 7 * 86_400_000;
const checkpoint = z.object({
  createdAfter: z.iso.datetime(),
  since: z.iso.datetime().optional(),
  cursor: z.string().optional(),
  seenCursors: z.array(z.string()).max(10_000).optional(),
  startedAt: z.iso.datetime().optional(),
  inventoryAt: z.iso.datetime().optional(),
  inventory: z.boolean().optional(),
});

export function granolaFolderCovered(
  id: string,
  selected: Set<string>,
  folders: GranolaFolder[],
): boolean {
  const parents = new Map(folders.map((folder) => [folder.id, folder.parent_folder_id]));
  const seen = new Set<string>();
  let current: string | null | undefined = id;
  while (current && !seen.has(current)) {
    if (selected.has(current)) return true;
    seen.add(current);
    current = parents.get(current);
  }
  return false;
}

export function granolaEvents(
  note: GranolaNote,
  transcript: string | null,
  integration: IntegrationRow,
): IntegrationEvent[] {
  if (note.deleted_at) return [];
  if (validatePublicUrl(note.web_url)) throw new Error('granola_invalid_source_url');
  const title = note.title?.trim() ? note.title : 'Untitled meeting';
  const summary = note.summary_markdown?.trim() ? note.summary_markdown : note.summary_text;
  const digest = createHash('sha256').update(JSON.stringify({ note, transcript })).digest('hex');
  const visibility = createHash('sha256')
    .update(
      JSON.stringify([
        integration.visibilityDefault,
        integration.connectedByUserId,
        [...(integration.visibilityDefaultUserIds ?? [])].sort(),
      ]),
    )
    .digest('hex')
    .slice(0, 16);
  // Small immutable parts keep long transcripts inside the ordinary evidence path.
  const sections = [
    { kind: 'summary', text: summary },
    ...(transcript ? [{ kind: 'transcript', text: transcript }] : []),
  ];
  return sections.flatMap(({ kind, text }) => {
    const chunks = text.match(/[\s\S]{1,12000}/gu) ?? [''];
    return chunks.map((content, part) => ({
      provider: 'granola',
      externalObjectId: note.id,
      dedupKey: `granola:${note.id}:${note.updated_at}:${digest}:${visibility}:${kind}:${part}`,
      eventType: `meeting.${kind}`,
      signalClass: 'communication',
      eventClass: 'communication',
      occurredAt: new Date(note.calendar_event?.scheduled_start_time ?? note.created_at),
      actor: {
        ...(note.owner.name ? { name: note.owner.name } : {}),
        ...(note.owner.email ? { email: note.owner.email } : {}),
      },
      contentText: `${title}\n${kind === 'summary' ? 'Granola summary (generated or edited)' : 'Granola transcript'} — part ${part + 1}/${chunks.length}\n${content}${kind === 'summary' && !transcript ? '\nTranscript unavailable; summary-only capture.' : ''}`,
      extra: {
        url: note.web_url,
        granola: {
          note_id: note.id,
          revision: note.updated_at,
          content_digest: digest,
          section: kind,
          part,
          part_count: chunks.length,
          transcript_available: Boolean(transcript),
          attendees: note.attendees,
          calendar_event: note.calendar_event,
          created_at: note.created_at,
          folder_ids: note.folder_membership.map((folder) => folder.id),
        },
      },
    }));
  });
}

interface SyncInput {
  integration: IntegrationRow;
  tokens: unknown;
  selections: SyncSelection[];
  ctx: SyncContext;
  target?: SyncTarget;
}

async function sync(input: SyncInput) {
  const { integration, tokens, selections, ctx } = input;
  const folders = await listGranolaFolders(tokens);
  const available = new Set(folders.map((folder) => folder.id));
  const states = new Map<string, z.infer<typeof checkpoint>>();
  const partialFailures: SyncPartialFailure[] = [];
  for (const selection of selections) {
    if (selection.kind !== 'granola.folder') continue;
    if (!available.has(selection.externalId)) {
      partialFailures.push({
        resource: `granola.folder:${selection.externalId}`,
        error: 'Granola folder access revoked',
      });
      continue;
    }
    // A missing activation cutoff must never turn into an unrestricted historical import.
    states.set(
      selection.externalId,
      granolaParse(checkpoint, await ctx.loadCursor(`granola.folder:${selection.externalId}`)),
    );
  }
  async function capture(id: string) {
    const note = await getGranolaNote(tokens, id);
    if (!note || note.deleted_at) return;
    const eligible = new Set(
      [...states]
        .filter(([, state]) => Date.parse(note.created_at) >= Date.parse(state.createdAfter))
        .map(([folder]) => folder),
    );
    if (
      !note.folder_membership.some((folder) => granolaFolderCovered(folder.id, eligible, folders))
    )
      return;
    const transcript = await getGranolaTranscript(tokens, note.id);
    const covered = [...eligible].filter((selected) =>
      note.folder_membership.some((folder) =>
        granolaFolderCovered(folder.id, new Set([selected]), folders),
      ),
    );
    const events = granolaEvents(note, transcript, integration);
    for (const event of events) event.extra = { ...event.extra, granola_selected_folders: covered };
    await ctx.writeEvents(events);
  }
  if (input.target?.resourceType === 'granola.note') {
    if (/^not_[a-zA-Z0-9]+$/.test(input.target.externalId)) await capture(input.target.externalId);
    return { partialFailures };
  }
  const continuations: SyncContinuation[] = [];
  for (const [folder, state] of states) {
    const now = new Date().toISOString();
    const inventory = state.cursor
      ? Boolean(state.inventory)
      : !state.inventoryAt || Date.now() - Date.parse(state.inventoryAt) >= FULL_INVENTORY_MS;
    const startedAt = state.startedAt ?? now;
    const params = new URLSearchParams({
      folder_id: folder,
      created_after: state.createdAfter,
      page_size: '30',
    });
    if (state.cursor) params.set('cursor', state.cursor);
    if (!inventory && state.since) params.set('updated_after', state.since);
    let raw: unknown;
    let seenCursors = new Set(state.seenCursors ?? (state.cursor ? [state.cursor] : []));
    try {
      raw = await granolaRequest(tokens, `/notes?${params.toString()}`);
    } catch (error) {
      if (!(state.cursor && error instanceof GranolaHttpError && error.status === 400)) throw error;
      // Restart an expired page cursor inside the same consented time window.
      params.delete('cursor');
      seenCursors = new Set();
      raw = await granolaRequest(tokens, `/notes?${params.toString()}`);
    }
    const page = granolaParse(granolaNoteList, raw);
    for (const note of page.notes) if (!note.deleted_at) await capture(note.id);
    if (page.hasMore) {
      if (!page.cursor || seenCursors.has(page.cursor))
        throw new Error('granola_invalid_pagination');
      if (seenCursors.size >= 10_000) throw new Error('granola_pagination_limit');
      seenCursors.add(page.cursor);
      const continuation = { resourceType: 'granola.folder', externalId: folder };
      const next = {
        ...state,
        cursor: page.cursor,
        seenCursors: [...seenCursors],
        startedAt,
        inventory,
      };
      if (ctx.saveCursorWithContinuations)
        await ctx.saveCursorWithContinuations(`granola.folder:${folder}`, next, [continuation]);
      else await ctx.saveCursor(`granola.folder:${folder}`, next);
      continuations.push(continuation);
    } else {
      await ctx.saveCursor(`granola.folder:${folder}`, {
        createdAfter: state.createdAfter,
        since: new Date(Date.parse(startedAt) - 5 * 60_000).toISOString(),
        inventoryAt: inventory ? startedAt : state.inventoryAt,
      });
    }
  }
  return { continuations, partialFailures };
}

export const granolaProvider: ApiKeyIntegrationProvider = {
  id: 'granola',
  displayLabel: 'Granola',
  authentication: 'api_key',
  syncSelectionPolicy: {
    recovery: 'per_resource',
    resolveTarget: (selections, target) =>
      target.resourceType === 'granola.note'
        ? selections
        : selections.filter(
            (selection) =>
              selection.kind === target.resourceType && selection.externalId === target.externalId,
          ),
  },
  ...defineResourceAccess({
    async browseResources(_identity, tokens) {
      const folders = await listGranolaFolders(tokens);
      return folders.map((folder) => {
        const names = [folder.name];
        const seen = new Set([folder.id]);
        let parent = folders.find((candidate) => candidate.id === folder.parent_folder_id);
        while (parent && !seen.has(parent.id)) {
          names.unshift(parent.name);
          seen.add(parent.id);
          parent = folders.find((candidate) => candidate.id === parent?.parent_folder_id);
        }
        return { kind: 'granola.folder', externalId: folder.id, label: names.join(' / ') };
      });
    },
  }),
  backfill: sync,
  incrementalSync: sync,
  handleWebhook({ integration, payload }) {
    const event = z.object({ note_id: z.string().regex(/^not_[a-zA-Z0-9]+$/) }).safeParse(payload);
    return Promise.resolve({
      events: [],
      syncTaskDisposition: 'handled' as const,
      syncTasks: event.success
        ? [
            {
              integrationId: integration.id,
              teamId: integration.teamId,
              triggeredBy: 'webhook' as const,
              resourceType: 'granola.note',
              externalId: event.data.note_id,
            },
          ]
        : [],
    });
  },
  provisionWebhooks: provisionGranolaWebhooks,
  deprovisionWebhook: deprovisionGranolaWebhook,
};
