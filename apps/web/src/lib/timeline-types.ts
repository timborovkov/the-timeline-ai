import type { EventVisibility } from '@timeline/db/contracts/workspace-access';
import type { EventSource, SearchEventArtifactCluster } from '@timeline/shared/team-scope';
import type {
  ImpactItem,
  TimelineGroupingVersion,
  TimelineMomentDiagnostic,
  TimelineMomentsPageVersion,
  TimelineMomentDto,
} from '@timeline/shared/timeline-moments';
import type { TimelineMomentHeader } from '@timeline/shared/timeline-moments/header';

import type { TimelineCapturedFile } from '@/lib/timeline-captured-files';

export type TimelineArtifactCluster = SearchEventArtifactCluster;
export type WebTimelineMomentDto = TimelineMomentDto<TimelineEvent, TimelineArtifactCluster>;

export interface TimelinePage {
  version?: TimelineMomentsPageVersion;
  groupingVersion?: TimelineGroupingVersion;
  mode?: 'moments' | 'events';
  moments?: WebTimelineMomentDto[];
  /** Materialized moment headers; Moments mode loads each moment's events on expand. */
  headers?: TimelineMomentHeader[];
  /** The deep-linked moment, when it is visible to the viewer. */
  focusedMomentId?: string | null;
  pinnedMomentIds?: string[];
  diagnostics?: {
    mode: 'moments' | 'events';
    scannedPageCount: number;
    scannedRawEventCount: number;
    returnedRawEventCount: number;
    returnedMomentCount: number | null;
    maxScanPagesReached: boolean;
    boundaryCursorAdjusted: boolean;
    providerMetadata: {
      total: number;
      affectedEventCount: number;
      byProvider: Record<string, { count: number; missingFields: Record<string, number> }>;
      diagnostics: TimelineMomentDiagnostic[];
    };
  };
  items: TimelineEvent[];
  nextCursor: string | null;
  authors: Record<string, { id: string; name: string | null; email: string }>;
  audioUrls: Record<string, string>;
  impactItems: Record<string, ImpactItem[]>;
  artifactClusters: Record<string, TimelineArtifactCluster>;
  capturedFiles: Record<string, TimelineCapturedFile[]>;
}

export interface TimelineEvent {
  id: string;
  teamId: string;
  authorUserId: string | null;
  source: EventSource;
  contentText: string | null;
  contentAudioUrl: string | null;
  occurredAt: string;
  createdAt: string;
  visibility: EventVisibility;
  visibilityUserIds: string[] | null;
  visibilityOwnerUserId: string | null;
  sourceMetadata: unknown;
}

/** A moment's member events, loaded when its row expands. */
export interface TimelineMomentEventsPayload {
  momentId: string;
  items: TimelineEvent[];
  /** True when the moment holds more events than were returned. */
  truncated: boolean;
  authors: Record<string, { id: string; name: string | null; email: string }>;
  audioUrls: Record<string, string>;
  impactItems: Record<string, ImpactItem[]>;
  artifactClusters: Record<string, TimelineArtifactCluster>;
  capturedFiles: Record<string, TimelineCapturedFile[]>;
}
