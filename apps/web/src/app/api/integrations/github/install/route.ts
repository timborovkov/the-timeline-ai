import { githubAppInstallationUrl } from '@timeline/shared/integrations';
import { NextResponse } from 'next/server';

import { auth } from '@/lib/auth';

export async function GET() {
  const session = await auth();
  if (!session?.user.id) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  try {
    return NextResponse.redirect(await githubAppInstallationUrl());
  } catch {
    return new Response(
      'GitHub could not open the app installation page. Try again, or ask your Timeline administrator to check the GitHub App credentials.',
      { status: 503 },
    );
  }
}
