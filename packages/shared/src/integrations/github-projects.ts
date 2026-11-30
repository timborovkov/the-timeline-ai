import { entities, integrationSelections, integrations, type Db } from '@timeline/db';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { createObject } from '#src/objects/index.js';
import { stringArrayFromUnknown, recordFromUnknown } from '#src/objects/row.js';
import { withTeam } from '#src/team-scope.js';

// Selection is the administrator's explicit choice of a repository. Organization
// selections do not imply that every repository is a separate Timeline project.
export async function linkSelectedSoftwareProjects(
  db: Db,
  teamId: string,
  userId: string,
  integrationId: string,
  provider: 'github' | 'sentry',
  postCommitDb: Db,
  postCommitEffects: (() => void | Promise<void>)[],
) {
  const kind = provider === 'github' ? 'github.repo' : 'sentry.project';
  const identityKey = provider === 'github' ? 'github_repository' : 'sentry_project';
  const selected = await db
    .select({ id: integrationSelections.id, repo: integrationSelections.externalId })
    .from(integrationSelections)
    .innerJoin(integrations, eq(integrations.id, integrationSelections.integrationId))
    .where(
      and(
        eq(integrations.id, integrationId),
        eq(integrations.teamId, teamId),
        eq(integrations.provider, provider),
        eq(integrations.visibilityDefault, 'team'),
        eq(integrationSelections.visibility, 'team'),
        eq(integrationSelections.selectionKind, kind),
        isNull(integrationSelections.linkedObjectId),
      ),
    )
    .orderBy(integrationSelections.externalId);
  const scope = withTeam(db, teamId, userId);
  for (const selection of selected) {
    const repo = selection.repo;
    const alias = provider === 'github' ? repo : 'sentry:' + repo;
    const slug = /^[\w.-]+\/([\w.-]+)$/.exec(repo)?.[1];
    if (!slug) continue;
    // Match a prior full repository identity first. Reuse a short project name
    // only if it is unclaimed by another repository with the same basename.
    const candidates = await db
      .select()
      .from(entities)
      .where(
        and(
          eq(entities.teamId, teamId),
          eq(entities.type, 'project'),
          isNull(entities.mergedIntoId),
          sql`(lower(${entities.metadata}->>${identityKey}) = lower(${repo}) or lower(${entities.canonicalName}) in (lower(${slug}), lower(${alias})) or exists (
        select 1 from jsonb_array_elements_text(${entities.aliases}) a where lower(a) = lower(${alias})
      ))`,
        ),
      );
    const exact = candidates.filter((row) => {
      const identity = recordFromUnknown(row.metadata)[identityKey];
      return (
        (typeof identity === 'string' && identity.toLowerCase() === repo.toLowerCase()) ||
        [row.canonicalName, ...stringArrayFromUnknown(row.aliases)].some(
          (name) => name.toLowerCase() === alias.toLowerCase(),
        )
      );
    });
    const eligible = exact.length
      ? exact
      : candidates.filter((row) => {
          const metadata = recordFromUnknown(row.metadata);
          return (
            !metadata.github_repository &&
            !metadata.sentry_project &&
            !stringArrayFromUnknown(row.aliases).some((name) => name.includes('/'))
          );
        });
    if (eligible.length > 1 || eligible[0]?.archivedAt) continue;
    let project = eligible[0];
    if (project && !exact.length) {
      const other = await db
        .select({ id: integrationSelections.id })
        .from(integrationSelections)
        .innerJoin(integrations, eq(integrations.id, integrationSelections.integrationId))
        .where(
          and(
            eq(integrations.teamId, teamId),
            eq(integrationSelections.selectionKind, kind),
            eq(integrationSelections.linkedObjectId, project.id),
            sql`lower(${integrationSelections.externalId}) <> lower(${repo})`,
          ),
        )
        .limit(1);
      if (other.length) project = undefined;
    }
    const id =
      project?.id ??
      (
        await createObject(
          db,
          { ...scope, postCommitDb, postCommitEffects },
          {
            type: 'project',
            canonicalName: candidates.length ? alias : slug,
            aliases: [alias],
            metadata: { [identityKey]: repo },
            status: 'active',
            actor: { kind: 'user', userId },
          },
        )
      ).id;
    await db
      .update(integrationSelections)
      .set({ linkedObjectId: id })
      .where(eq(integrationSelections.id, selection.id));
  }
}
