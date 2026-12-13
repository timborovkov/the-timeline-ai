import { redirect } from 'next/navigation';

import { ImportForm } from '@/app/app/connections/import/import-form';
import { requirePageScope } from '@/lib/action-scope';

export default async function ImportPage({
  searchParams,
}: {
  searchParams: Promise<{ provider?: string }>;
}) {
  const [{ scope }, { provider }] = await Promise.all([requirePageScope(), searchParams]);
  const role = await scope.requireMembership();
  if (role !== 'owner' && role !== 'admin') redirect('/app/connections/sources');
  const options = await scope.boardImports.options();
  return (
    <section className="mx-auto max-w-3xl space-y-5 px-4 py-8">
      <h1 className="text-2xl font-semibold">Import and keep in sync</h1>
      <ImportForm
        sources={options.sources.filter((s) => !provider || s.provider === provider)}
        boards={options.boards.map((b) => ({
          id: b.id,
          name: b.name,
          acceptsTasks: b.acceptsTasks,
          acceptsDeals: b.acceptsDeals,
        }))}
        projects={options.projects}
      />
    </section>
  );
}
