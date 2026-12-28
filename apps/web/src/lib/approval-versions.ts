import {
  areTaskVersions,
  isNewerProposal,
  taskProposalName,
} from '@timeline/shared/suggestions/versions';

import { isActionableSuggestionStatus } from '@/lib/suggestion-status';

interface VersionItem {
  id: string;
  status: string;
  operation: string;
  targetKind: string;
  targetId: string | null;
  title: string;
  proposedPayload: Record<string, unknown>;
  createdAt?: string;
}

interface VersionBundle<Item> {
  id: string;
  audienceKey?: string;
  items: Item[];
}

export interface ProposalVersion<Bundle, Item> {
  bundle: Bundle;
  item: Item;
}

/**
 * Shows competing proposals for one task as a single row, led by the newest, which is
 * the one bulk acceptance keeps. `versions` maps every member to its group, newest first.
 */
export function foldTaskVersions<Item extends VersionItem, Bundle extends VersionBundle<Item>>(
  bundles: Bundle[],
) {
  type Version = ProposalVersion<Bundle, Item> & { createdAt: string };
  const candidates: Version[] = bundles
    .flatMap((bundle) =>
      bundle.items.flatMap((item) =>
        bundle.audienceKey && item.createdAt && isActionableSuggestionStatus(item.status)
          ? [{ bundle, item, createdAt: item.createdAt }]
          : [],
      ),
    )
    .sort((left, right) => (isNewerProposal(proposal(left), proposal(right)) ? -1 : 1));
  // Names narrow the comparison, so a long queue stays linear.
  const groupsByName = new Map<string, Version[][]>();
  for (const candidate of candidates) {
    const key = `${candidate.bundle.audienceKey ?? ''}\n${taskProposalName(proposal(candidate))}`;
    const groups = groupsByName.get(key) ?? [];
    groupsByName.set(key, groups);
    const group = groups.find(
      ([lead]) => lead !== undefined && areTaskVersions(proposal(lead), proposal(candidate)),
    );
    if (group) group.push(candidate);
    else groups.push([candidate]);
  }
  const versions = new Map<string, ProposalVersion<Bundle, Item>[]>();
  const folded = new Set<string>();
  for (const group of [...groupsByName.values()].flat()) {
    if (group.length < 2) continue;
    for (const [index, member] of group.entries()) {
      versions.set(member.item.id, group);
      if (index > 0) folded.add(member.item.id);
    }
  }
  return {
    versions,
    bundles:
      folded.size === 0
        ? bundles
        : bundles.flatMap((bundle) => {
            const items = bundle.items.filter((item) => !folded.has(item.id));
            return items.length > 0 ? [{ ...bundle, items }] : [];
          }),
  };
}

function proposal<Item extends VersionItem>(version: { item: Item; createdAt: string }) {
  return { ...version.item, createdAt: version.createdAt };
}
