'use server';

import { users } from '@timeline/db';
import { displayObjectTitle } from '@timeline/shared/objects';
import { TASK_OPEN_STATUSES_EXCLUDED } from '@timeline/shared/task-statuses';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';

import { resolveScope } from '@/lib/action-scope';
import { db } from '@/lib/db';
import { handoffBodySchema, resolveHandoffSources } from '@/lib/handoff-snapshot';
import { runSentryServerAction } from '@/lib/sentry-action';

export async function saveProjectHandoff(sessionId: string, messageId: string) {
  return runSentryServerAction('save_project_handoff', async () => {
    const unavailable = {
      ok: false,
      error:
        'Start a fresh Ask session pinned to the project and ask it to cite evidence from List events.',
    };
    if (!z.uuid().safeParse(sessionId).success || !z.uuid().safeParse(messageId).success)
      return unavailable;
    const got = await resolveScope();
    if (!got.ok) return unavailable;
    const { scope } = got;
    const chat = await scope.objects.getChatSession(sessionId);
    const projectId = chat?.session.pinnedEntityId;
    if (!projectId) return unavailable;
    const turn = chat.messages.find((row) => {
      const content = row.content as { ui_message?: { id?: string } } | null;
      return row.role === 'assistant' && content?.ui_message?.id === messageId;
    });
    if (!turn) return unavailable;
    const content = turn.content as {
      text?: unknown;
      handoff_provenance?: unknown;
      interrupted?: boolean;
    };
    if (content.interrupted) return unavailable;
    const [project, tasks, members] = await Promise.all([
      scope.objects.getObjectRecord(projectId),
      scope.objects.listObjects({
        type: 'task',
        primaryProjectId: projectId,
        archived: false,
        statusNotCaseInsensitive: [...TASK_OPEN_STATUSES_EXCLUDED],
        limit: 100,
      }),
      scope.timeline.listMembers(),
    ]);
    if (project?.type !== 'project') return unavailable;
    const activeMembers = new Set(members.map((member) => member.userId));
    const ownerIds = [
      ...new Set(
        tasks.flatMap((task) => {
          const owner = task.assigneeUserId ?? task.ownerUserId;
          return owner && activeMembers.has(owner) ? [owner] : [];
        }),
      ),
    ];
    const ownerRows = ownerIds.length
      ? await db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, ownerIds))
      : [];
    const ownerNames = new Map(ownerRows.map((row) => [row.id, row.name]));
    const body = handoffBodySchema.safeParse({
      project: displayObjectTitle(project),
      answer: content.text,
      sources: content.handoff_provenance,
      commitments: tasks.map((task) => ({
        id: task.id,
        title: displayObjectTitle(task),
        owner: ownerNames.get(task.assigneeUserId ?? task.ownerUserId ?? '') ?? null,
      })),
    });
    if (!body.success || !(await resolveHandoffSources(scope, body.data.sources)))
      return unavailable;
    const id = await scope.handoffs.create(projectId, turn.id, body.data);
    if (!id) return unavailable;
    return { ok: true, id };
  });
}
