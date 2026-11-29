import Link from 'next/link';

import type { MarketingMoreLink } from '@/components/marketing/editorial-more';

export function EditorialMoreLink({ more }: { more?: MarketingMoreLink }) {
  if (!more) return null;
  return (
    <span className="mt-3 block">
      <Link
        href={more.href}
        className="rounded-sm font-medium text-fg underline underline-offset-4 outline-none hover:text-signal focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        {more.label}
      </Link>
    </span>
  );
}
