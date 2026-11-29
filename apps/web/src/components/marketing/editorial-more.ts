export interface MarketingMoreLink {
  href: string;
  label: string;
}

export function moreLinkText(more?: MarketingMoreLink): string {
  return more ? ` ${more.label}: ${more.href}` : '';
}
