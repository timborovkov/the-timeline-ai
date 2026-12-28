import { z } from 'zod';

import { defineAgentTool } from '#src/agent/tools/define.js';
import { artifactRefCitation } from '#src/citation.js';
import { UUID_RE } from '#src/identifiers.js';
import { fenceExternalContent } from '#src/llm/external-content.js';
import { childLogger } from '#src/logger.js';
import * as objects from '#src/objects/index.js';
import {
  serializeObjectRow,
  serializeObjectRowsWithProjects,
} from '#src/objects/tool-serialization.js';
import { OBJECT_TYPES } from '#src/objects/types.js';
import { taskCategorySchema } from '#src/task-categories/types.js';
import { type TeamScope } from '#src/team-scope.js';

const log = childLogger('agent:tools');

export const objectTypeSchema = z.enum(OBJECT_TYPES);
const searchObjectNotesInput = z.object({
  query: z.string().trim().min(1).max(500),
  objectId: z.string().regex(UUID_RE).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

const getEntityInput = z.object({
  idOrName: z.string().trim().min(1).max(200),
});

const searchObjectsStructuredInput = z.object({
  query: z.string().trim().min(1).max(300),
  type: z.union([objectTypeSchema, z.array(objectTypeSchema).max(10)]).optional(),
  status: z
    .union([z.string().trim().max(40), z.array(z.string().trim().max(40)).max(20)])
    .optional(),
  stage: z
    .union([z.string().trim().max(40), z.array(z.string().trim().max(40)).max(20)])
    .optional(),
  ownerUserId: z.string().regex(UUID_RE).nullable().optional(),
  assigneeUserId: z.string().regex(UUID_RE).nullable().optional(),
  category: z.union([taskCategorySchema, z.array(taskCategorySchema).max(15)]).optional(),
  uncategorized: z.boolean().optional(),
  primaryProjectId: z.string().regex(UUID_RE).optional(),
  dueAfter: z.iso.datetime().optional(),
  dueBefore: z.iso.datetime().optional(),
  archived: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

const objectUpdateFieldSchema = z.enum([
  'status',
  'stage',
  'priority',
  'ownerUserId',
  'assigneeUserId',
  'dueAt',
]);

const executeObjectUpdateInput = z.object({
  entityId: z.string().regex(UUID_RE),
  field: objectUpdateFieldSchema,
  expectedCurrentValue: z.unknown(),
  newValue: z.unknown(),
  reason: z.string().trim().min(1).max(500),
});

const executeObjectMergeInput = z.object({
  objectIds: z.array(z.string().regex(UUID_RE)).min(2).max(10),
  survivorId: z.string().regex(UUID_RE),
  reason: z.string().trim().min(1).max(1000),
});

const executeObjectCreateInput = z
  .object({
    type: objectTypeSchema.default('other'),
    canonicalName: z.string().trim().min(1).max(200),
    status: z.string().trim().min(1).max(40).optional(),
    stage: z.string().trim().max(40).nullable().optional(),
    priority: z.number().int().min(1).max(4).nullable().optional(),
    ownerUserId: z.string().regex(UUID_RE).nullable().optional(),
    assigneeUserId: z.string().regex(UUID_RE).nullable().optional(),
    dueAt: z.iso.datetime().nullable().optional(),
    aliases: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
    parentObjectId: z.string().regex(UUID_RE).nullable().optional(),
    reason: z.string().trim().min(1).max(1000),
  })
  .refine((input) => !input.parentObjectId || input.type === 'task', {
    message: 'parentObjectId is only supported when creating a task',
    path: ['parentObjectId'],
  });

const executeObjectArchiveInput = z.object({
  entityId: z.string().regex(UUID_RE),
  reason: z.string().trim().min(1).max(1000),
});

interface ObjectUpdateReadable {
  status?: unknown;
  stage?: unknown;
  priority?: unknown;
  ownerUserId?: unknown;
  assigneeUserId?: unknown;
  dueAt?: unknown;
}

function currentObjectValue(
  object: ObjectUpdateReadable,
  field: z.infer<typeof objectUpdateFieldSchema>,
) {
  const raw = object[field];
  return raw instanceof Date ? raw.toISOString() : (raw ?? null);
}

function normalizedValueForPatch(field: z.infer<typeof objectUpdateFieldSchema>, value: unknown) {
  const normalized = objects.normalizeObjectPatchValue(field, value);
  if (field === 'dueAt') {
    return normalized === null ? null : new Date(normalized as string);
  }
  return normalized;
}

export function valuesMatchForApproval(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function previewValue(value: unknown): string {
  if (value === null || value === undefined) return 'empty';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

function sortedUnique(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function sameIdSet(left: string[], right: string[]): boolean {
  return JSON.stringify(sortedUnique(left)) === JSON.stringify(sortedUnique(right));
}

function compactMergePreview(
  preview: Awaited<ReturnType<TeamScope['objects']['getObjectMergePreview']>>,
) {
  return {
    survivor_id: preview.survivorId,
    survivor_citation: artifactRefCitation({ kind: 'object', id: preview.survivorId }),
    objects: preview.objects.map((object) => ({
      id: object.id,
      citation: artifactRefCitation({ kind: 'object', id: object.id }),
      name: object.canonicalName,
      type: object.type,
      status: object.status,
      stage: object.stage,
      aliases: object.aliases,
    })),
    aliases_to_add: preview.aliasesToAdd,
    counts: preview.counts,
  };
}

export function objectKindForCitation(row: Pick<objects.ObjectRow, 'type'>): 'object' | 'task' {
  return row.type === 'task' || row.type === 'follow_up' ? 'task' : 'object';
}

export const objectsTools = [
  defineAgentTool({
    name: 'list_team_members',
    capability: 'read',
    description:
      'List active team members and their user IDs. Use before assigning ownerUserId, assigneeUserId, responsibleUserId, visibilityUserIds, or filtering work by a teammate name.',
    inputSchema: z.object({}),
    groups: ['core'],
    run: async ({ scope }) => {
      const members = await scope.timeline.listMembers();
      return {
        count: members.length,
        members: members.map((member) => ({
          user_id: member.userId,
          role: member.role,
          name: member.name,
          email: member.email,
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'get_entity',
    capability: 'read',
    description:
      "Look up one entity (person, company, project, topic) by exact UUID or canonical-name/alias match. Returns the entity, its 20 most recent facts (capped — call search_timeline if you need more depth on a specific topic), its visibility-filtered source events with event_ids, and the top 10 co-occurring entities. Use this for 'tell me about <name>' or to resolve a name into an entity id before searching.",
    inputSchema: getEntityInput,
    groups: ['core'],
    run: async ({ scope }, { idOrName }) => {
      // Cap the payload for agent calls so a chatty entity doesn't blow
      // the LLM context. 20 facts + 10 co-occurring is enough to anchor
      // an answer; the agent can call search_timeline for breadth.
      const profile = await scope.timeline.getEntity(idOrName, {
        factLimit: 20,
        coOccurringLimit: 10,
      });
      if (!profile) return { found: false };
      // Explicitly project event fields (allowlist) instead of spreading
      // `...e` — keeps the LLM-visible surface in sync with list_events /
      // get_event, and a future field added to EntityProfile.events can't
      // silently leak. content_text is fenced so prompt-injection in
      // entity source events can't bypass Rule 8.
      return {
        found: true,
        ...profile,
        citation: artifactRefCitation({ kind: 'object', id: profile.entity.id }),
        events: profile.events.map((e) => ({
          event_id: e.id,
          citation: artifactRefCitation({ kind: 'timeline_event', id: e.id }),
          occurred_at: e.occurredAt.toISOString(),
          source: e.source,
          author_user_id: e.authorUserId,
          sender: e.sender,
          resolved_sender_object: e.resolvedSenderObject,
          sender_resolution_status: e.senderResolutionStatus,
          content_text: fenceExternalContent(e.contentText, {
            source: e.source,
            eventId: e.id,
          }),
          has_audio: Boolean(e.contentAudioUrl),
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'get_object',
    capability: 'read',
    description:
      "Look up a workspace object (task, deal, project, person, company, follow_up, etc.) by UUID or canonical name. Returns its status/stage/owner/due_at, the most recent suggested+applied changes, any notes, related objects, and open child tasks. Use this for 'what's the status of <X>' or before proposing a change to verify the current value.",
    inputSchema: z.object({ idOrName: z.string().trim().min(1).max(200) }),
    groups: ['objects'],
    run: async ({ scope }, { idOrName }) => {
      const result = await scope.objects.getObject(idOrName);
      if (!result) return { found: false };
      const [primaryProject] = await scope.objects.listPrimaryProjectsForTasks([result.id]);
      return {
        found: true,
        id: result.id,
        citation: artifactRefCitation({
          kind: result.type === 'task' || result.type === 'follow_up' ? 'task' : 'object',
          id: result.id,
        }),
        type: result.type,
        name: result.canonicalName,
        status: result.status,
        stage: result.stage,
        priority: result.priority,
        owner_user_id: result.ownerUserId,
        assignee_user_id: result.assigneeUserId,
        due_at: result.dueAt?.toISOString() ?? null,
        task_category: result.taskCategory,
        task_category_mode: result.taskCategoryMode,
        task_category_status: result.taskCategoryStatus,
        primary_project: primaryProject
          ? {
              id: primaryProject.projectId,
              name: primaryProject.projectName,
              archived: primaryProject.archivedAt !== null,
            }
          : null,
        archived: result.archivedAt !== null,
        updatedAt: result.updatedAt.toISOString(),
        relationships: result.relationships.map((r) => ({
          id: r.id,
          kind: r.kind,
          otherName: r.otherName,
          fromEntityId: r.direction === 'out' ? result.id : r.otherId,
          toEntityId: r.direction === 'out' ? r.otherId : result.id,
        })),
        notes: result.notes.slice(0, 10).map((n) => ({
          id: n.id,
          citation: artifactRefCitation({ kind: 'object_note', id: n.id }),
          body: fenceExternalContent(n.body, { source: 'object_note', eventId: n.id }),
          entityId: result.id,
          authorUserId: n.authorUserId,
          updatedAt: n.updatedAt.toISOString(),
        })),
        recent_changes: result.recentChanges.slice(0, 20).map((c) => ({
          id: c.id,
          field: c.field,
          status: c.status,
          actor_kind: c.actorKind,
          changed_at: c.changedAt.toISOString(),
        })),
        open_tasks: result.openTasks.slice(0, 20).map((t) => ({
          id: t.id,
          citation: artifactRefCitation({ kind: 'task', id: t.id }),
          name: t.canonicalName,
          status: t.status,
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'search_objects',
    capability: 'read',
    description:
      'Deterministic structured search over workspace objects by name/alias/text plus type, status, stage, owner, assignee, due range, archived, and limit. Prefer this over semantic search when the user gives object names, fields, statuses, dates, or route context. Returns object/task citations.',
    inputSchema: searchObjectsStructuredInput,
    groups: ['objects'],
    run: async ({ scope }, input) => {
      const filter: objects.ObjectSearchFilter = {
        query: input.query,
        limit: input.limit ?? 20,
      };
      if (input.type) filter.type = input.type;
      if (input.status) filter.status = input.status;
      if (input.stage) filter.stage = input.stage;
      if (input.ownerUserId !== undefined) filter.ownerUserId = input.ownerUserId;
      if (input.assigneeUserId !== undefined) filter.assigneeUserId = input.assigneeUserId;
      if (input.category) filter.taskCategory = input.category;
      if (input.uncategorized) filter.taskCategoryNull = true;
      if (input.primaryProjectId) filter.primaryProjectId = input.primaryProjectId;
      if (input.dueAfter) filter.dueAfter = new Date(input.dueAfter);
      if (input.dueBefore) filter.dueBefore = new Date(input.dueBefore);
      if (input.archived !== undefined) filter.archived = input.archived;
      const rows = await scope.objects.searchObjects(filter);
      const serialized = await serializeObjectRowsWithProjects(scope, rows);
      return {
        count: rows.length,
        mode: 'structured',
        objects: rows.map((row, index) => ({
          ...serialized[index],
          pin_target: { kind: 'object' as const, key: row.id },
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'list_objects',
    capability: 'read',
    description:
      "List workspace objects with optional filters. Use this for 'what deals are open' or 'show me suggested tasks'. Returns id, name, type, status, stage, owner, and due_at for each match. Capped at 50; narrow the filter if you need fewer.",
    inputSchema: z.object({
      type: z.string().max(40).optional(),
      status: z.string().max(40).optional(),
      stage: z.string().max(40).optional(),
      ownerUserId: z.string().regex(UUID_RE).optional(),
      category: taskCategorySchema.optional(),
      uncategorized: z.boolean().optional(),
      primaryProjectId: z.string().regex(UUID_RE).optional(),
      archived: z.boolean().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    groups: ['objects'],
    run: async ({ scope }, input) => {
      const filter: objects.ObjectListFilter = { limit: input.limit ?? 50 };
      if (input.type && (objects.OBJECT_TYPES as readonly string[]).includes(input.type)) {
        filter.type = input.type as objects.ObjectType;
      }
      if (input.status) filter.status = input.status;
      if (input.stage) filter.stage = input.stage;
      if (input.ownerUserId) filter.ownerUserId = input.ownerUserId;
      if (input.category) filter.taskCategory = input.category;
      if (input.uncategorized) filter.taskCategoryNull = true;
      if (input.primaryProjectId) filter.primaryProjectId = input.primaryProjectId;
      if (input.archived !== undefined) filter.archived = input.archived;
      const rows = await scope.objects.listObjects(filter);
      return {
        count: rows.length,
        objects: await serializeObjectRowsWithProjects(scope, rows),
      };
    },
  }),
  defineAgentTool({
    name: 'list_tasks',
    capability: 'read',
    description:
      "Convenience over list_objects for tasks. Filters by status (default: not 'done' and not 'cancelled') and optionally by ownerUserId. Use for 'what's on my plate' or 'what tasks are blocked'.",
    inputSchema: z.object({
      status: z.string().max(40).optional(),
      ownerUserId: z.string().regex(UUID_RE).optional(),
      category: taskCategorySchema.optional(),
      uncategorized: z.boolean().optional(),
      primaryProjectId: z.string().regex(UUID_RE).optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    groups: ['objects'],
    run: async ({ scope }, input) => {
      const filter: objects.ObjectListFilter = {
        type: 'task',
        archived: false,
        limit: input.limit ?? 50,
        // Push the default "active" status set into the DB filter as
        // a positive allow-list rather than post-filtering in memory.
        // Otherwise a workspace dominated by closed tasks would see
        // `limit=50` rows fetched, most of them done/cancelled, and
        // post-filter would leave the agent with a handful of active
        // ones — under-reporting actual workload.
        //
        // `open` is included because that's what `createObject`
        // defaults to when a user creates a task via /app/objects/new
        // (versus 'suggested' for agent-created or 'todo' once it
        // moves into the workflow). Excluding it would silently hide
        // freshly-created human tasks from the agent.
        status: input.status ?? ['suggested', 'open', 'todo', 'doing', 'blocked'],
      };
      if (input.ownerUserId) filter.ownerUserId = input.ownerUserId;
      if (input.category) filter.taskCategory = input.category;
      if (input.uncategorized) filter.taskCategoryNull = true;
      if (input.primaryProjectId) filter.primaryProjectId = input.primaryProjectId;
      const rows = await scope.objects.listObjects(filter);
      const serialized = await serializeObjectRowsWithProjects(scope, rows);
      return {
        count: rows.length,
        tasks: serialized,
      };
    },
  }),
  defineAgentTool({
    name: 'recent_changes',
    capability: 'read',
    description:
      "Recent applied or legacy suggested object-change audit rows. Use this for 'what changed today' on object records. Use list_pending_approvals for bundled approval-queue proposals awaiting review.",
    inputSchema: z.object({
      entityId: z.string().regex(UUID_RE).optional(),
      status: z.enum(['applied', 'suggested', 'rejected']).optional(),
      since: z.iso.datetime().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    groups: ['objects'],
    run: async ({ scope }, input) => {
      const filter: Parameters<typeof objects.listObjectChanges>[2] = {
        limit: input.limit ?? 30,
      };
      if (input.entityId) filter.entityId = input.entityId;
      if (input.status) filter.status = input.status;
      if (input.since) filter.since = new Date(input.since);
      const rows = await scope.objects.listObjectChanges(filter);
      return {
        count: rows.length,
        changes: rows.map((c) => ({
          id: c.id,
          entity_id: c.entityId,
          entity_name: c.entityName,
          field: c.field,
          status: c.status,
          actor_kind: c.actorKind,
          previous_value: c.previousValue,
          new_value: c.newValue,
          changed_at: c.changedAt.toISOString(),
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'search_object_notes',
    capability: 'read',
    description:
      'Semantic search across object discussion comments, including durable Q&A notes. Use before search_timeline for reusable answers, policies, procedures, discussion decisions, and "what is the answer to..." questions. Returns note_id citations plus the owning object; pending proposals are not included.',
    inputSchema: searchObjectNotesInput,
    groups: ['core'],
    run: async ({ scope }, input) => {
      const args: Parameters<typeof scope.timeline.searchObjectNotes>[0] = {
        query: input.query,
      };
      if (input.objectId) args.objectId = input.objectId;
      if (input.limit) args.limit = input.limit;
      const results = await scope.timeline.searchObjectNotes(args);
      const fenced = results.map((result) => ({
        note_id: result.noteId,
        note_citation: artifactRefCitation({ kind: 'object_note', id: result.noteId }),
        object_id: result.objectId,
        object_citation: artifactRefCitation({ kind: 'object', id: result.objectId }),
        object_name: result.objectName,
        object_type: result.objectType,
        body:
          fenceExternalContent(result.body, {
            source: 'object_note',
            eventId: result.noteId,
          }) ?? '',
        score: result.score,
        updated_at: result.updatedAt,
        evidence: result.evidence.map((ev) => ({
          raw_event_id: ev.rawEventId,
          quote: fenceExternalContent(ev.quote, {
            source: 'object_note_evidence',
            eventId: ev.rawEventId,
          }),
        })),
      }));
      return { count: fenced.length, results: fenced };
    },
  }),
  defineAgentTool({
    name: 'execute_object_create',
    capability: 'mutation',
    userApproval: 'required',
    description:
      'Approval-required dashboard action. Directly create a canonical object/task after the user approves in chat. Use only for explicit commands like "create a project called X" or "add a task to follow up with Y". This writes canonical state through createObject and does NOT create a background approval queue item.',
    inputSchema: executeObjectCreateInput,
    groups: ['actions'],
    run: async ({ scope }, input) => {
      const createInput: objects.CreateObjectInput = {
        type: input.type,
        canonicalName: input.canonicalName,
        ...(input.status !== undefined ? { status: input.status } : {}),
        stage: input.stage ?? null,
        priority: input.priority ?? null,
        ownerUserId: input.ownerUserId ?? null,
        assigneeUserId: input.assigneeUserId ?? null,
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        ...(input.aliases !== undefined ? { aliases: input.aliases } : {}),
        parentObjectId: input.parentObjectId ?? null,
        actor: { kind: 'agent', userId: scope.userId },
      };
      const object = await scope.objects.createObject(createInput);
      return {
        ok: true,
        object_id: object.id,
        object_citation: artifactRefCitation({
          kind: objectKindForCitation(object),
          id: object.id,
        }),
        object: serializeObjectRow(object),
        message: `Created ${object.type}: ${object.canonicalName}.`,
      };
    },
  }),
  defineAgentTool({
    name: 'execute_object_update',
    capability: 'mutation',
    userApproval: 'required',
    description:
      'Approval-required dashboard action. Directly update one field on an existing object after the user approves in chat. Use only for explicit user commands like "set this deal status to won" or "move this task due date to tomorrow". First call get_object or retrieve_workspace_context, then pass the observed current value as expectedCurrentValue so stale state is rejected. This does NOT create a background approval queue item.',
    inputSchema: executeObjectUpdateInput,
    groups: ['actions'],
    run: async ({ scope }, input) => {
      const current = await scope.objects.getObjectRecord(input.entityId);
      if (!current) return { ok: false, error: 'not_found' };
      const currentValue = currentObjectValue(current, input.field);
      const normalizedExpected = objects.normalizeObjectPatchValue(
        input.field,
        input.expectedCurrentValue,
      );
      if (!valuesMatchForApproval(currentValue, normalizedExpected)) {
        return {
          ok: false,
          error: 'stale_state',
          message:
            'The object changed since this action was prepared. Re-read the object before retrying.',
          object_citation: artifactRefCitation({ kind: 'object', id: input.entityId }),
          field: input.field,
          expected_value: normalizedExpected,
          current_value: currentValue,
        };
      }
      const normalizedNewValue = normalizedValueForPatch(input.field, input.newValue);
      const patch: objects.ObjectPatch = { [input.field]: normalizedNewValue };
      const result = await scope.objects.updateObject(input.entityId, patch, {
        kind: 'agent',
        userId: scope.userId,
      });
      const newValue = currentObjectValue(result.object, input.field);
      return {
        ok: true,
        object_id: result.object.id,
        object_citation: artifactRefCitation({ kind: 'object', id: result.object.id }),
        field: input.field,
        previous_value: currentValue,
        new_value: newValue,
        changed_fields: result.changedFields,
        message:
          result.changedFields.length === 0
            ? `No change needed: ${current.canonicalName} already had ${input.field} set to ${previewValue(
                currentValue,
              )}.`
            : `Updated ${current.canonicalName}: ${input.field} changed from ${previewValue(
                currentValue,
              )} to ${previewValue(newValue)}.`,
      };
    },
  }),
  defineAgentTool({
    name: 'execute_object_archive',
    capability: 'mutation',
    userApproval: 'required',
    description:
      'Approval-required dashboard action. Directly archive one existing object/task after the user approves in chat. Use only for explicit archive/cancel commands. First resolve the object with search_objects/get_object/retrieve_workspace_context and show the user the object citation. This runs canonical archiveObject, reconciles duplicate archive suggestions, and does NOT create a background approval queue item.',
    inputSchema: executeObjectArchiveInput,
    groups: ['actions'],
    run: async ({ scope, options }, input) => {
      const current = await scope.objects.getObjectRecord(input.entityId);
      if (!current) return { ok: false, error: 'not_found' };
      const archived = await scope.objects.archiveObject(input.entityId, {
        kind: 'agent',
        userId: scope.userId,
      });
      const reconciledApprovals = archived.changedFields.includes('archivedAt')
        ? await scope.suggestions
            .reconcileCanonicalChange({
              targetKind: archived.type === 'task' ? 'task' : 'object',
              targetId: archived.id,
              operation: 'archive_or_cancel',
              reason: 'The chat agent archived this object after explicit in-chat approval.',
            })
            .catch((err: unknown) => {
              const safeError = options.sanitizeError?.(err) ?? err;
              log.warn(
                { err: safeError, objectId: archived.id },
                'object archive reconcile failed',
              );
              options.onToolError?.(safeError, {
                tool: 'execute_object_archive:reconcile',
              });
              return 0;
            })
        : 0;
      return {
        ok: true,
        object_id: archived.id,
        object_citation: artifactRefCitation({
          kind: objectKindForCitation(archived),
          id: archived.id,
        }),
        archived: archived.archivedAt !== null,
        changed_fields: archived.changedFields,
        reconciled_approvals: reconciledApprovals,
        message:
          archived.changedFields.length === 0
            ? `${current.canonicalName} was already archived.`
            : `Archived ${current.canonicalName}.`,
      };
    },
  }),
  defineAgentTool({
    name: 'execute_object_merge',
    capability: 'mutation',
    userApproval: 'required',
    description:
      'Approval-required dashboard action. Directly merge duplicate objects after the user approves in chat. Use only for explicit merge commands. First resolve and preview all target objects with search_objects/get_object/retrieve_workspace_context; then pass all objectIds and the survivorId. This re-previews before executing, rejects stale/resolved ids, runs the canonical merge path, and does NOT create a background approval queue item.',
    inputSchema: executeObjectMergeInput,
    groups: ['actions'],
    run: async ({ scope, options }, input) => {
      const expectedIds = sortedUnique(input.objectIds);
      const preview = await scope.objects.getObjectMergePreview(input.objectIds, input.survivorId);
      const previewIds = preview.objects.map((object) => object.id);
      if (preview.survivorId !== input.survivorId || !sameIdSet(previewIds, expectedIds)) {
        return {
          ok: false,
          error: 'stale_state',
          message:
            'The merge targets changed since this action was prepared. Re-preview the objects before retrying.',
          expected_object_ids: expectedIds,
          current_object_ids: sortedUnique(previewIds),
          preview: compactMergePreview(preview),
        };
      }
      const mergedIds = input.objectIds.filter((id) => id !== input.survivorId);
      const result = await scope.objects.mergeObjects({
        survivorId: input.survivorId,
        mergedIds,
        actor: { kind: 'agent', userId: scope.userId },
      });
      const reconciledApprovals = await scope.suggestions
        .reconcileObjectMerge({
          survivorId: result.survivor.id,
          mergedIds: result.mergedIds,
          reason: 'The chat agent merged these objects after explicit in-chat approval.',
        })
        .catch((err: unknown) => {
          const safeError = options.sanitizeError?.(err) ?? err;
          log.warn(
            { err: safeError, survivorId: result.survivor.id },
            'object merge reconcile failed',
          );
          options.onToolError?.(safeError, { tool: 'execute_object_merge:reconcile' });
          return 0;
        });
      return {
        ok: true,
        survivor_id: result.survivor.id,
        survivor_citation: artifactRefCitation({ kind: 'object', id: result.survivor.id }),
        merged_ids: result.mergedIds,
        merged_citations: result.mergedIds.map((id) => artifactRefCitation({ kind: 'object', id })),
        aliases: result.survivor.aliases,
        reconciled_approvals: reconciledApprovals,
        message: `Merged ${String(result.mergedIds.length)} object${
          result.mergedIds.length === 1 ? '' : 's'
        } into ${result.survivor.canonicalName}.`,
      };
    },
  }),
];
