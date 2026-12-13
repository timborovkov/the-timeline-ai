import { UUID_RE } from '@timeline/shared/identifiers';
import type { Metadata } from 'next';

import { HistoryBackLink } from '@/components/history-back-link';
import { NewObjectForm } from '@/components/objects/new-object-form';
import { PageHeader } from '@/components/page-header';
import { requirePageScope } from '@/lib/action-scope';
import { loadProjectFilterRows } from '@/lib/project-filter-options';

export const metadata: Metadata = {
  title: 'New object',
  description: 'Create a tracked timeline object.',
};

const objectsBackLink = <HistoryBackLink fallbackHref="/app/objects" label="Back" />;

const EMPTY_SEARCH_PARAMS: Record<string, string | string[] | undefined> = {};

export default async function NewObjectPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ scope }, query] = await Promise.all([
    requirePageScope(),
    searchParams ?? Promise.resolve(EMPTY_SEARCH_PARAMS),
  ]);
  const projectParam = Array.isArray(query.project) ? query.project[0] : query.project;
  const projects = await loadProjectFilterRows({
    listObjects: (filter) => scope.objects.listObjects(filter),
    selected: projectParam ?? '',
  });
  const returnToParam = Array.isArray(query.returnTo) ? query.returnTo[0] : query.returnTo;
  const defaultProjectId =
    projectParam &&
    UUID_RE.test(projectParam) &&
    projects.some((project) => project.id === projectParam)
      ? projectParam
      : '';
  const returnTo = returnToParam?.startsWith('/app/') ? returnToParam : undefined;
  return (
    <div className="space-y-6">
      <PageHeader
        title="New object"
        subtitle="Add a person, project, task, or other record. Link evidence and details after creating it."
        leading={objectsBackLink}
      />
      <NewObjectForm
        projects={projects.map((project) => ({ id: project.id, label: project.canonicalName }))}
        defaultProjectId={defaultProjectId}
        defaultType={query.type === 'project' ? 'project' : 'task'}
        {...(returnTo ? { returnTo } : {})}
      />
    </div>
  );
}
