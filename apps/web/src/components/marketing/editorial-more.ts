export interface MarketingMoreLink {
  href: string;
  label: string;
}

export type MarketingMore = MarketingMoreLink | readonly MarketingMoreLink[];

export function moreList(more?: MarketingMore): readonly MarketingMoreLink[] {
  if (!more) return [];
  return 'href' in more ? [more] : more;
}

export function moreLinkText(more?: MarketingMore): string {
  return moreList(more)
    .map((item) => ` ${item.label}: ${item.href}`)
    .join('');
}
