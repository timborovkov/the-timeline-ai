'use client';

import type { ObjectDetail, TaskPrimaryProjectRow } from '@timeline/shared/objects/types';
import { useRouter } from 'next/navigation';

import { updateObjectAction } from '@/app/actions/objects';
import { ChatViewContextBinder } from '@/components/chat/chat-view-context';
import { ObjectPeekPanel } from '@/components/objects/object-peek-panel';
import { notifyAction } from '@/lib/notify';
import { objectDetailHref } from '@/lib/object-links';
import { statusOptionsForType } from '@/lib/object-status-options';

// The project select stays pending until the action response, which carries the
// re-rendered project, so choosing and committing need no extra work here.
function ignoreProjectEvent(): void {
  return undefined;
}

export function ObjectIndexPeek({
  detail,
  pinned,
  userId,
  members,
  projects,
  primaryProject,
  closeHref,
  returnTo,
  taskCategoriesEnabled,
}: {
  detail: ObjectDetail;
  pinned: boolean;
  userId: string;
  members: { id: string; label: string }[];
  projects: { id: string; label: string }[];
  primaryProject: TaskPrimaryProjectRow | null;
  closeHref: string;
  returnTo: string;
  taskCategoriesEnabled: boolean;
}) {
  const router = useRouter();
  // updateObjectAction and setTaskProjectAction revalidate on success, so their
  // responses already re-render this peek. Refresh only to resync after a failure.
  const resync = () => {
    router.refresh();
  };
  return (
    <>
      <ChatViewContextBinder
        viewKey={`object:${detail.id}`}
        kind="object"
        href={returnTo}
        label={detail.canonicalName}
        objectId={detail.id}
      />
      <ObjectPeekPanel
        task={detail}
        connectedWork={detail.connectedWork}
        provenance={detail.provenance}
        notes={detail.notes}
        recentChanges={detail.recentChanges}
        initialPinned={pinned}
        currentUserId={userId}
        columns={statusOptionsForType(detail.type, detail.status)}
        members={members}
        projects={projects}
        taskCategoriesEnabled={taskCategoriesEnabled}
        primaryProject={primaryProject}
        closeHref={closeHref}
        objectHref={objectDetailHref(detail.id, returnTo)}
        onUpdate={async (id, patch) => {
          const result = await notifyAction({
            id: `object:${id}:update`,
            loading: 'Saving object…',
            success: 'Object updated',
            error: 'Couldn’t update object',
            run: () =>
              updateObjectAction({
                ...patch,
                id,
                ...(patch.dueAt !== undefined ? { dueAt: patch.dueAt?.toISOString() ?? null } : {}),
              }),
          });
          return result;
        }}
        onProjectChange={ignoreProjectEvent}
        onProjectChangeCommitted={ignoreProjectEvent}
        onProjectChangeReverted={resync}
      />
    </>
  );
}
