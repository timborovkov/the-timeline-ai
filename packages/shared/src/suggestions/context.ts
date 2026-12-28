import type { Db } from '@timeline/db';
import type { TeamRole } from '@timeline/db/contracts/workspace-access';

import type { BoardScope } from '#src/boards/index.js';
import type { CalendarScope } from '#src/calendar/index.js';
import type { chatStructured as defaultChatStructured } from '#src/llm/chat.js';
import { childLogger } from '#src/logger.js';
import type { ObjectScope } from '#src/objects/index.js';
import type { SuggestionAcceptanceUnitOfWork } from '#src/suggestions/acceptance-transaction.js';

type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | DbTx;

export interface SuggestionScopeDeps {
  db: Db;
  teamId: string;
  userId: string;
  ensureMember: (role?: TeamRole) => Promise<TeamRole>;
  requireTeamMember: (otherUserId: string) => Promise<void>;
  objects: ObjectScope;
  boards: BoardScope;
  calendar: CalendarScope;
  chatStructured?: typeof defaultChatStructured;
  /** Pauses acceptance for race tests before application, outside pack evidence locks. */
  beforeApplyItem?: (itemId: string) => Promise<void>;
  acceptance: SuggestionAcceptanceUnitOfWork;
  recordMaintenanceWorker?: boolean;
  /** Team-visible object reads by the system principal, for verifying native tracker proposals. */
  systemObjects: () => Pick<ObjectScope, 'getObjectRecord' | 'listObjects'>;
}

export const log = childLogger('suggestions');

export interface SuggestionContext extends SuggestionScopeDeps {
  chatStructured: typeof defaultChatStructured;
  teamMemberDirectoryPromise: Promise<{
    labelsById: Map<string, string>;
    match: (value: unknown) => string | null;
  }> | null;
  boardLaneLabelsByBoardId: Map<string, Promise<Map<string, string>>>;
  /** Accepts a prerequisite sibling item while another item is being applied. */
  acceptSiblingItem: (itemId: string) => Promise<boolean>;
}
