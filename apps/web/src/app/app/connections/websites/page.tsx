import { getEnv } from '@timeline/shared/env';

import { WebsiteManager } from '@/app/app/connections/websites/website-manager';
import { requirePageScope } from '@/lib/action-scope';
export const metadata = { title: 'Website sources' };
export default async function WebsitesPage({
  searchParams,
}: {
  searchParams: Promise<{ source?: string }>;
}) {
  const { source } = await searchParams;
  const initialSourceId = source && /^[a-f0-9-]{36}$/i.test(source) ? source : undefined;
  const { scope } = await requirePageScope();
  const [role, settings] = await Promise.all([
    scope.requireMembership(),
    scope.calendar.getCalendarSettings(),
  ]);
  return (
    <WebsiteManager
      {...(initialSourceId ? { initialSourceId } : {})}
      canManage={role !== 'member'}
      timezone={settings.defaultTimezone}
      schedulesEnabled={getEnv().WEBSITE_SCHEDULES_ENABLED}
    />
  );
}
