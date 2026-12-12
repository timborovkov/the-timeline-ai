import type { Db } from '@timeline/db';
import type { TeamRole } from '@timeline/db/contracts/workspace-access';

/** The membership and post-commit hooks every domain scope receives from `withTeam`. */
export interface TeamScopeCore {
  teamId: string;
  userId: string;
  requireMembership: (minRole?: TeamRole) => Promise<TeamRole>;
  requireTeamMember: (otherUserId: string) => Promise<void>;
  isTeamMember: (otherUserId: string) => Promise<boolean>;
  postCommitEffects?: (() => void | Promise<void>)[];
  postCommitDb?: Db;
}
