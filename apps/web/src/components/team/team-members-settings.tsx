import { TeamInviteCards } from '@/components/team/team-invite-cards';
import type {
  RemovedTeamMemberRow,
  TeamInviteRow,
  TeamMemberMap,
  TeamMemberRow,
} from '@/components/team/team-member-types';
import { MembersCard } from '@/components/team/team-members-card';

export type {
  RemovedTeamMemberRow,
  TeamInviteRow,
  TeamMemberMap,
  TeamMemberRow,
} from '@/components/team/team-member-types';

export function TeamMembersSettings({
  members,
  userMap,
  isAdmin,
  isOwner,
  currentUserId,
  invites,
  removedMembers,
}: {
  members: TeamMemberRow[];
  userMap: TeamMemberMap;
  isAdmin: boolean;
  isOwner: boolean;
  currentUserId: string;
  invites: TeamInviteRow[];
  removedMembers: RemovedTeamMemberRow[];
}) {
  return (
    <>
      <MembersCard
        members={members}
        userMap={userMap}
        isAdmin={isAdmin}
        isOwner={isOwner}
        currentUserId={currentUserId}
      />
      {isAdmin ? (
        <TeamInviteCards
          isOwner={isOwner}
          invites={invites}
          removedMembers={removedMembers}
          userMap={userMap}
        />
      ) : null}
    </>
  );
}
