import { IDENTITY_FACET_KINDS, RELATIONSHIP_KINDS } from '@timeline/db/contracts/object-kinds';
import { z } from 'zod';

import {
  type AgentToolContext,
  proposalMetadata,
  defineAgentTool,
} from '#src/agent/tools/define.js';
import { objectTypeSchema } from '#src/agent/tools/objects.js';
import { UUID_RE } from '#src/identifiers.js';
import { suggestionDedupeKey, type CreateSuggestionInput } from '#src/suggestions/index.js';
import { createMemberMatcher } from '#src/suggestions/member-match.js';
import {
  enrichTaskProposalCategories,
  enrichTaskProposalCategory,
  type TaskProposalBatchClassifier,
} from '#src/task-categories/proposal.js';
import { type TeamScope } from '#src/team-scope.js';
import { agentAttribution } from '#src/timeline/agent-capture.js';

const listPendingApprovalsInput = z.object({
  status: z.enum(['pending', 'failed']).default('pending'),
  limit: z.number().int().min(1).max(50).optional(),
});

const reviseSuggestionInput = z.object({
  itemId: z.string().regex(UUID_RE),
  feedback: z.string().trim().min(1).max(2000),
});

const suggestTaskInput = z
  .object({
    title: z.string().trim().min(1).max(200),
    dueAt: z.iso.datetime().optional(),
    ownerUserId: z.string().regex(UUID_RE).optional(),
    assigneeUserId: z.string().regex(UUID_RE).optional(),
    ownerName: z.string().trim().min(1).max(200).optional(),
    assigneeName: z.string().trim().min(1).max(200).optional(),
    priority: z.number().int().min(1).max(4).optional(),
    note: z.string().trim().max(1000).optional(),
    parentObjectId: z.string().regex(UUID_RE).optional(),
    createProjectName: z.string().trim().min(1).max(200).optional(),
  })
  .refine((input) => !(input.parentObjectId && input.createProjectName), {
    message: 'Choose an existing project or propose a new project, not both',
  });

const relationshipMemoryItemSchema = z
  .object({
    kind: z.literal('add_relationship'),
    fromEntityId: z.string().regex(UUID_RE).optional(),
    toEntityId: z.string().regex(UUID_RE).optional(),
    fromName: z.string().trim().min(1).max(200).optional(),
    toName: z.string().trim().min(1).max(200).optional(),
    relationshipKind: z.enum(RELATIONSHIP_KINDS),
  })
  .superRefine((item, ctx) => {
    if ([item.fromEntityId, item.fromName].filter(Boolean).length !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['fromEntityId'],
        message: 'Provide exactly one relationship source endpoint',
      });
    }
    if ([item.toEntityId, item.toName].filter(Boolean).length !== 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['toEntityId'],
        message: 'Provide exactly one relationship target endpoint',
      });
    }
  });

const objectMemoryItemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create_object'),
    type: objectTypeSchema.default('other'),
    canonicalName: z.string().trim().min(1).max(200),
    aliases: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
    status: z.string().trim().min(1).max(40).optional(),
    stage: z.string().trim().max(40).nullable().optional(),
    priority: z.number().int().min(1).max(4).nullable().optional(),
    ownerUserId: z.string().regex(UUID_RE).nullable().optional(),
    assigneeUserId: z.string().regex(UUID_RE).nullable().optional(),
    ownerName: z.string().trim().min(1).max(200).optional(),
    assigneeName: z.string().trim().min(1).max(200).optional(),
    dueAt: z.iso.datetime().nullable().optional(),
    parentObjectId: z.string().regex(UUID_RE).optional(),
    createProjectName: z.string().trim().min(1).max(200).optional(),
  }),
  z.object({
    kind: z.literal('update_object'),
    entityId: z.string().regex(UUID_RE),
    canonicalName: z.string().trim().min(1).max(200).optional(),
    aliases: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
    status: z.string().trim().min(1).max(40).optional(),
    stage: z.string().trim().max(40).nullable().optional(),
    priority: z.number().int().min(1).max(4).nullable().optional(),
    ownerUserId: z.string().regex(UUID_RE).nullable().optional(),
    assigneeUserId: z.string().regex(UUID_RE).nullable().optional(),
    ownerName: z.string().trim().min(1).max(200).optional(),
    assigneeName: z.string().trim().min(1).max(200).optional(),
    dueAt: z.iso.datetime().nullable().optional(),
  }),
  z.object({
    kind: z.literal('add_identity_facet'),
    entityId: z.string().regex(UUID_RE),
    facetKind: z.enum(IDENTITY_FACET_KINDS),
    value: z.string().trim().min(1).max(300),
    normalizedValue: z.string().trim().min(1).max(300).optional(),
    provider: z.string().trim().min(1).max(80).nullable().optional(),
    externalId: z.string().trim().min(1).max(200).nullable().optional(),
    linkedUserId: z.string().regex(UUID_RE).nullable().optional(),
  }),
  z.object({
    kind: z.literal('add_note'),
    entityId: z.string().regex(UUID_RE),
    body: z.string().trim().min(1).max(5000),
  }),
  relationshipMemoryItemSchema,
]);

const suggestObjectMemoryInput = z
  .object({
    title: z.string().trim().min(1).max(200),
    summary: z.string().trim().max(1000).nullable().optional(),
    reason: z.string().trim().max(1000).nullable().optional(),
    confidence: z.enum(['low', 'medium', 'high']).default('medium'),
    evidence: z
      .array(
        z.object({
          rawEventId: z.string().regex(UUID_RE),
          quote: z.string().trim().max(1000).nullable().optional(),
        }),
      )
      .max(10)
      .optional(),
    items: z.array(objectMemoryItemSchema).min(1).max(10),
  })
  .superRefine((input, ctx) => {
    input.items.forEach((item, index) => {
      if (item.kind !== 'create_object') return;
      if (item.parentObjectId && item.createProjectName) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', index, 'parentObjectId'],
          message: 'Choose an existing project or propose a new project, not both',
        });
      }
      if (item.type !== 'task' && (item.parentObjectId || item.createProjectName)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', index, 'parentObjectId'],
          message: 'Project fields are only valid for task proposals',
        });
      }
    });
  });

interface ProposedPeople {
  ownerUserId?: string | null | undefined;
  ownerName?: string | undefined;
  assigneeUserId?: string | null | undefined;
  assigneeName?: string | undefined;
}

/**
 * Turns names into member IDs while the agent can still correct them. A name nobody
 * fits would otherwise surface to the reviewer as a failed approval.
 */
async function resolveProposedPeople<T extends ProposedPeople>(
  { scope, options }: Pick<AgentToolContext, 'scope' | 'options'>,
  proposals: readonly T[],
): Promise<
  | { ok: true; proposals: T[] }
  | { ok: false; message: string; members: { user_id: string; name: string }[] }
> {
  const wanted = proposals.some(
    (item) =>
      (!item.ownerUserId && Boolean(item.ownerName)) ||
      (!item.assigneeUserId && Boolean(item.assigneeName)),
  );
  if (!wanted) return { ok: true, proposals: [...proposals] };
  const members = await scope.timeline.listMembers();
  const match = createMemberMatcher(members);
  // A team agent has no single person behind it, so "me" stays unmatched there.
  const speaker =
    options.toolMode !== 'proposal_only' && members.some((member) => member.userId === scope.userId)
      ? scope.userId
      : null;
  const unmatched = new Set<string>();
  const resolve = (name: string | undefined, id: string | null | undefined) => {
    if (id || !name) return id;
    const resolved = /^@?(?:me|myself)$/i.test(name) ? speaker : match(name);
    if (!resolved) unmatched.add(name);
    return resolved ?? undefined;
  };
  const resolved = proposals.map((item) => ({
    ...item,
    ownerUserId: resolve(item.ownerName, item.ownerUserId),
    ownerName: undefined,
    assigneeUserId: resolve(item.assigneeName, item.assigneeUserId),
    assigneeName: undefined,
  }));
  if (unmatched.size === 0) return { ok: true, proposals: resolved };
  return {
    ok: false,
    message: `Nothing was recorded. These names do not match exactly one team member: ${[...unmatched].join(', ')}. Call this tool again with the member's user_id. If the person is not in the list, leave the owner or assignee out and mention them in the note or title instead.`,
    members: members.map((member) => ({
      user_id: member.userId,
      name: member.name?.trim() ? member.name : member.email,
    })),
  };
}

async function resolveTaskProposalProject(
  scope: TeamScope,
  input: {
    parentObjectId?: string | undefined;
    createProjectName?: string | undefined;
  },
): Promise<{
  parentObjectId: string | null;
  projectName: string | null;
  createProjectName: string | null;
}> {
  const parentProject = input.parentObjectId
    ? await scope.objects.getObjectRecord(input.parentObjectId)
    : null;
  if (
    input.parentObjectId &&
    (parentProject?.type !== 'project' || Boolean(parentProject.archivedAt))
  ) {
    throw new Error('parentObjectId must reference one active project');
  }
  const matchingNamedProjects = input.createProjectName
    ? await scope.objects.findActiveProjectsByNameOrAlias(input.createProjectName)
    : [];
  if (matchingNamedProjects.length > 1) throw new Error('Proposed project name is ambiguous');
  const existingNamedProject = matchingNamedProjects[0] ?? null;
  return {
    parentObjectId: parentProject?.id ?? existingNamedProject?.id ?? null,
    projectName:
      parentProject?.canonicalName ??
      existingNamedProject?.canonicalName ??
      input.createProjectName ??
      null,
    createProjectName: existingNamedProject ? null : (input.createProjectName ?? null),
  };
}

export const proposalsTools = [
  defineAgentTool({
    name: 'list_pending_approvals',
    capability: 'read',
    description:
      'List visible approval-backed proposals that are not canonical yet. Use this before claiming durable memory is approved, and when checking whether an alias, identity facet, object note, relationship, task, or calendar proposal is already pending.',
    inputSchema: listPendingApprovalsInput,
    groups: ['objectMemory', 'suggestions', 'approvals'],
    run: async ({ scope }, input) => {
      const suggestions = await scope.suggestions.listSuggestions({
        status: input.status,
        limit: input.limit ?? 20,
      });
      const matchingSuggestions = suggestions.flatMap((suggestion) => {
        const items = suggestion.items.filter((item) => item.status === input.status);
        return items.length > 0 ? [{ ...suggestion, items }] : [];
      });
      return {
        count: matchingSuggestions.reduce(
          (itemCount, suggestion) => itemCount + suggestion.items.length,
          0,
        ),
        canonical: false,
        note: 'These approval proposals are pending workspace state, not canonical truth until accepted.',
        approvals: matchingSuggestions.map((suggestion) => ({
          suggestion_id: suggestion.id,
          status: suggestion.status,
          title: suggestion.title,
          summary: suggestion.summary,
          reason: suggestion.reason,
          confidence: suggestion.confidence,
          created_at: suggestion.createdAt.toISOString(),
          updated_at: suggestion.updatedAt.toISOString(),
          evidence: suggestion.evidence.map((ev) => ({
            raw_event_id: ev.rawEventId,
            quote: ev.quote,
            occurred_at: ev.occurredAt?.toISOString() ?? null,
            source: ev.source,
            sender_name: ev.senderName,
            sender_handle: ev.senderHandle,
            sender_timeline_name: ev.senderTimelineName,
            conversation_name: ev.conversationName,
            agent: ev.agent ? agentAttribution(ev.agent) : null,
          })),
          items: suggestion.items.map((item) => ({
            item_id: item.id,
            status: item.status,
            operation: item.operation,
            target_kind: item.targetKind,
            target_id: item.targetId,
            result_id: item.resultId,
            title: item.title,
            description: item.description,
            proposed_payload: item.proposedPayload,
            failure_reason: item.failureReason,
          })),
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'revise_suggestion',
    capability: 'mutation',
    userApproval: 'none',
    description:
      'Rewrite one visible pending or failed approval proposal from the user’s correction. Call list_pending_approvals first to resolve the exact item_id. This changes only the unresolved proposal; it does not mutate canonical workspace state or source evidence.',
    inputSchema: reviseSuggestionInput,
    groups: ['objectMemory', 'suggestions', 'approvals', 'actions'],
    run: async ({ scope, options }, input) => {
      const updated = await scope.suggestions.reviseSuggestionItem(input);
      if (updated) {
        options.onApprovalDecision?.({
          decision: 'revised',
          itemCount: 1,
          isBulk: false,
        });
      }
      return updated
        ? {
            ok: true,
            item_id: input.itemId,
            canonical: false,
            message: 'Proposal updated. It still requires human acceptance.',
          }
        : {
            ok: false,
            item_id: input.itemId,
            message: 'Proposal is no longer editable or is not visible.',
          };
    },
  }),
  defineAgentTool({
    name: 'suggest_task',
    capability: 'proposal',
    description:
      'Propose a new task with an automatic category preview. Records an approval-queue suggestion only; it does not create the canonical task or project until a human accepts it. Use parentObjectId only when exactly one listed active project clearly owns the task. Use createProjectName only when the evidence clearly names a new client or internal project that should be created with the task. Never use a deal, person, company, title match, co-mention, or ambiguous project; omit project fields instead of guessing.',
    inputSchema: suggestTaskInput,
    groups: ['suggestions', 'actions'],
    run: async ({ scope, options }, requested) => {
      const people = await resolveProposedPeople({ scope, options }, [requested]);
      if (!people.ok) return people;
      const input = people.proposals[0] ?? requested;
      const { parentObjectId, projectName, createProjectName } = await resolveTaskProposalProject(
        scope,
        input,
      );
      const dedupeKey = suggestionDedupeKey({
        tool: 'suggest_task',
        title: input.title,
        dueAt: input.dueAt ?? null,
        ownerUserId: input.ownerUserId ?? null,
        assigneeUserId: input.assigneeUserId ?? null,
        ownerName: input.ownerName ?? null,
        assigneeName: input.assigneeName ?? null,
        priority: input.priority ?? null,
        parentObjectId,
        createProjectName,
      });
      const metadata = input.note ? { agent_note: input.note, description: input.note } : {};
      const proposedPayload = await enrichTaskProposalCategory({
        proposedPayload: {
          canonicalName: input.title,
          dueAt: input.dueAt ?? null,
          ownerUserId: input.ownerUserId ?? null,
          assigneeUserId: input.assigneeUserId ?? null,
          ownerName: input.ownerName ?? null,
          assigneeName: input.assigneeName ?? null,
          priority: input.priority ?? null,
          parentObjectId,
          ...(projectName ? { projectName } : {}),
          ...(createProjectName ? { createProjectName } : {}),
          metadata,
        },
        fallbackTitle: input.title,
        ...(options.classifyTaskCategory ? { classify: options.classifyTaskCategory } : {}),
      });
      const suggestion = await scope.suggestions.createOrMergeSuggestionBundle({
        source: 'chat',
        title: `Create task: ${input.title}`,
        summary: input.note ?? null,
        reason: 'The chat conversation implies a concrete next action.',
        confidence: 'medium',
        dedupeKey,
        ...(options.toolMode === 'proposal_only'
          ? {
              visibility: 'team' as const,
              visibilityOwnerUserId: null,
              visibilityUserIds: null,
            }
          : {}),
        metadata: proposalMetadata(options, { tool: 'suggest_task' }),
        evidence: [],
        items: [
          {
            operation: 'create',
            targetKind: 'task',
            title: input.title,
            dedupeKey,
            proposedPayload,
          },
        ],
      });
      return {
        ok: true,
        id: suggestion.id,
        message: `Task suggestion recorded. A teammate can review it at /app/approvals.`,
      };
    },
  }),
  defineAgentTool({
    name: 'propose_object_change',
    capability: 'proposal',
    description:
      "Propose a change to an existing object's field (status, stage, priority, ownerUserId, assigneeUserId, dueAt). Records an approval-queue suggestion WITHOUT mutating the object. Use after get_object verifies the current value.",
    inputSchema: z.object({
      entityId: z.string().regex(UUID_RE),
      field: z.enum(['status', 'stage', 'priority', 'ownerUserId', 'assigneeUserId', 'dueAt']),
      newValue: z.unknown(),
      note: z.string().trim().max(500).optional(),
    }),
    groups: [],
    run: async ({ scope, options }, input) => {
      const dedupeKey = suggestionDedupeKey({
        tool: 'propose_object_change',
        entityId: input.entityId,
        field: input.field,
        newValue: input.newValue,
      });
      const suggestion = await scope.suggestions.createOrMergeSuggestionBundle({
        source: 'chat',
        title: `Update object ${input.entityId.slice(0, 8)}: ${input.field}`,
        summary: input.note ?? null,
        reason: 'The chat conversation implies a workspace object update.',
        confidence: 'medium',
        dedupeKey,
        ...(options.toolMode === 'proposal_only'
          ? {
              visibility: 'team' as const,
              visibilityOwnerUserId: null,
              visibilityUserIds: null,
            }
          : {}),
        metadata: proposalMetadata(options, { tool: 'propose_object_change' }),
        items: [
          {
            operation: 'update',
            targetKind: 'object',
            targetId: input.entityId,
            title: `Update ${input.field}`,
            dedupeKey,
            proposedPayload: { [input.field]: input.newValue },
          },
        ],
      });
      return {
        ok: true,
        suggestion_id: suggestion.id,
        message: 'Suggestion recorded. A teammate will review at /app/approvals.',
      };
    },
  }),
  defineAgentTool({
    name: 'suggest_object_memory',
    capability: 'proposal',
    description:
      'Create an approval-backed proposal for durable object memory. Use when the user gives lasting information about people, companies, projects, tasks, deals, calendar commitments, aliases, identity facets, relationships, notes, or typo/name cleanup. For a create_object task, use parentObjectId only when one listed active project clearly owns it, or createProjectName when the evidence clearly names a new project; omit both instead of guessing. Task proposals receive an automatic category preview. This queues approval only; it does not make memory canonical until accepted.',
    inputSchema: suggestObjectMemoryInput,
    groups: ['objectMemory', 'suggestions', 'actions'],
    run: async ({ scope, options }, input) => {
      const people = await resolveProposedPeople<(typeof input.items)[number] & ProposedPeople>(
        { scope, options },
        input.items,
      );
      if (!people.ok) return people;
      const items: CreateSuggestionInput['items'] = await Promise.all(
        people.proposals.map(async (item) => {
          if (item.kind === 'create_object') {
            const project =
              item.type === 'task'
                ? await resolveTaskProposalProject(scope, item)
                : { parentObjectId: null, projectName: null, createProjectName: null };
            return {
              operation: 'create' as const,
              targetKind: item.type === 'task' ? ('task' as const) : ('object' as const),
              title: `Create ${item.type}: ${item.canonicalName}`,
              dedupeKey: suggestionDedupeKey([
                'object-memory',
                item.kind,
                item.type,
                item.canonicalName,
                project.parentObjectId,
                project.createProjectName,
              ]),
              proposedPayload: {
                type: item.type,
                canonicalName: item.canonicalName,
                aliases: item.aliases,
                status: item.status,
                stage: item.stage,
                priority: item.priority,
                ownerUserId: item.ownerUserId,
                assigneeUserId: item.assigneeUserId,
                ownerName: item.ownerName,
                assigneeName: item.assigneeName,
                dueAt: item.dueAt,
                ...(project.parentObjectId ? { parentObjectId: project.parentObjectId } : {}),
                ...(project.projectName ? { projectName: project.projectName } : {}),
                ...(project.createProjectName
                  ? { createProjectName: project.createProjectName }
                  : {}),
                metadata: { object_memory: true },
              },
            };
          }
          if (item.kind === 'update_object') {
            return {
              operation: 'update' as const,
              targetKind: 'object' as const,
              targetId: item.entityId,
              title: 'Update object memory',
              dedupeKey: suggestionDedupeKey(['object-memory', item.kind, item.entityId, item]),
              proposedPayload: {
                canonicalName: item.canonicalName,
                aliases: item.aliases,
                status: item.status,
                stage: item.stage,
                priority: item.priority,
                ownerUserId: item.ownerUserId,
                assigneeUserId: item.assigneeUserId,
                ownerName: item.ownerName,
                assigneeName: item.assigneeName,
                dueAt: item.dueAt,
              },
            };
          }
          if (item.kind === 'add_identity_facet') {
            return {
              operation: 'create' as const,
              targetKind: 'identity_facet' as const,
              targetId: item.entityId,
              title: `Add ${item.facetKind} identity`,
              dedupeKey: suggestionDedupeKey([
                'object-memory',
                item.kind,
                item.entityId,
                item.facetKind,
                item.normalizedValue ?? item.value,
              ]),
              proposedPayload: {
                entityId: item.entityId,
                kind: item.facetKind,
                value: item.value,
                normalizedValue: item.normalizedValue,
                provider: item.provider,
                externalId: item.externalId,
                linkedUserId: item.linkedUserId,
              },
            };
          }
          if (item.kind === 'add_note') {
            return {
              operation: 'create' as const,
              targetKind: 'object_note' as const,
              targetId: item.entityId,
              title: 'Add object note',
              dedupeKey: suggestionDedupeKey([
                'object-memory',
                item.kind,
                item.entityId,
                item.body,
              ]),
              proposedPayload: { entityId: item.entityId, body: item.body },
            };
          }
          return {
            operation: 'create' as const,
            targetKind: 'object_relationship' as const,
            targetId: item.fromEntityId ?? null,
            title: `Add ${item.relationshipKind} relationship`,
            dedupeKey: suggestionDedupeKey([
              'object-memory',
              item.kind,
              item.fromEntityId ?? item.fromName,
              item.toEntityId ?? item.toName,
              item.relationshipKind,
            ]),
            proposedPayload: {
              fromEntityId: item.fromEntityId,
              toEntityId: item.toEntityId,
              fromName: item.fromName,
              toName: item.toName,
              kind: item.relationshipKind,
            },
          };
        }),
      );
      const taskProposals = items.flatMap((item, index) =>
        item.targetKind === 'task' && item.operation === 'create'
          ? [
              {
                key: String(index),
                proposedPayload: item.proposedPayload,
                fallbackTitle: item.title,
              },
            ]
          : [],
      );
      if (taskProposals.length > 0) {
        const classifyOne = options.classifyTaskCategory;
        const classify =
          options.classifyTaskCategories ??
          (classifyOne
            ? async (batch: Parameters<TaskProposalBatchClassifier>[0]) =>
                Promise.all(
                  batch.map(async ({ key, packet }) => ({
                    key,
                    ...(await classifyOne(packet)),
                  })),
                )
            : undefined);
        const enriched = await enrichTaskProposalCategories({
          proposals: taskProposals,
          ...(classify ? { classify } : {}),
        });
        for (const [index, item] of items.entries()) {
          const proposedPayload = enriched.get(String(index));
          if (proposedPayload) item.proposedPayload = proposedPayload;
        }
      }
      const createInput: CreateSuggestionInput = {
        source: 'chat',
        title: input.title,
        summary: input.summary ?? null,
        reason: input.reason ?? null,
        confidence: input.confidence,
        dedupeKey: suggestionDedupeKey(['object-memory-bundle', input.title, items]),
        ...(options.toolMode === 'proposal_only'
          ? {
              visibility: 'team' as const,
              visibilityOwnerUserId: null,
              visibilityUserIds: null,
            }
          : {}),
        metadata: proposalMetadata(options, { tool: 'suggest_object_memory' }),
        items,
      };
      const suggestion = await scope.suggestions.createOrMergeSuggestionBundle({
        ...createInput,
        ...(input.evidence
          ? {
              evidence: input.evidence.map((ev) => ({
                rawEventId: ev.rawEventId,
                quote: ev.quote ?? null,
              })),
            }
          : {}),
      });
      return {
        ok: true,
        suggestion_id: suggestion.id,
        suggestion,
        message: 'Object-memory proposal queued for approval.',
      };
    },
  }),
];
