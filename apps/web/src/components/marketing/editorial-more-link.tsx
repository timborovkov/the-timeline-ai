import Link from 'next/link';

import { moreList, type MarketingMore } from '@/components/marketing/editorial-more';

export function EditorialMoreLink({ more }: { more?: MarketingMore }) {
  const items = moreList(more);
  if (items.length === 0) return null;
  return (
    <span className="mt-3 flex flex-col gap-2">
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          className="rounded-sm font-medium text-fg underline underline-offset-4 outline-none hover:text-signal focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        >
          {item.label}
        </Link>
      ))}
    </span>
  );
}
