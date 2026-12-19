import { redirect } from 'next/navigation';

import { connectedProviderHref, connectionsHref } from '@/lib/connections';

export default async function PersonalConnectionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { connected, error, mcpError, mcpRevoked } = await searchParams;
  if (typeof mcpError === 'string' || typeof mcpRevoked === 'string') {
    const notice = new URLSearchParams();
    if (typeof mcpError === 'string') notice.set('mcpError', mcpError);
    else notice.set('mcpRevoked', '1');
    redirect(`/app/connect-agent?${notice.toString()}#connected-agents`);
  }
  if (typeof error === 'string') redirect(connectionsHref({ error }));
  if (typeof connected === 'string' && connected) redirect(connectedProviderHref(connected));
  redirect(connectionsHref());
}
