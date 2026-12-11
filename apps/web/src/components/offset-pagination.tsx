import Link from 'next/link';

import { RegionalNumber } from '@/components/regional-number';

const PAGE_LINK_CLASS = 'inline-flex min-h-11 items-center underline';

export function OffsetPageNav({
  label,
  page,
  hasNext,
  href,
  previousLabel,
  nextLabel,
  showPageNumber = false,
}: {
  label: string;
  page: number;
  hasNext: boolean;
  href: (page: number) => string;
  previousLabel: string;
  nextLabel: string;
  showPageNumber?: boolean;
}) {
  return (
    <nav aria-label={label} className="flex items-center gap-4 text-sm">
      {page > 1 ? (
        <Link className={PAGE_LINK_CLASS} href={href(page - 1)}>
          {previousLabel}
        </Link>
      ) : null}
      {showPageNumber ? <span>Page {page}</span> : null}
      {hasNext ? (
        <Link className={PAGE_LINK_CLASS} href={href(page + 1)}>
          {nextLabel}
        </Link>
      ) : null}
    </nav>
  );
}

export function AuditPagination({
  pathname,
  page,
  pageSize,
  rowCount,
  hasMore,
}: {
  pathname: string;
  page: number;
  pageSize: number;
  rowCount: number;
  hasMore: boolean;
}) {
  const offset = (page - 1) * pageSize;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <p className="text-fg-muted">
        Page <RegionalNumber value={page} /> ·{' '}
        {rowCount ? (
          <>
            Entries <RegionalNumber value={offset + 1} />–
            <RegionalNumber value={offset + rowCount} />
          </>
        ) : (
          'No entries'
        )}{' '}
        · Up to {pageSize} per page, newest first
      </p>
      <OffsetPageNav
        label="Audit pagination"
        page={page}
        hasNext={hasMore}
        href={(target) => `${pathname}?page=${target}`}
        previousLabel="Newer entries"
        nextLabel="Older entries"
      />
    </div>
  );
}
