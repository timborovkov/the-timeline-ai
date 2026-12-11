import { SettingsSection } from '@/components/section-heading';
import { PendingInvitesCard } from '@/components/team/pending-invites-card';
import { RemovedMembersCard } from '@/components/team/removed-members-card';
import { InviteMemberForm } from '@/components/team/team-forms';
import type {
  RemovedTeamMemberRow,
  TeamInviteRow,
  TeamMemberMap,
} from '@/components/team/team-member-types';

export function TeamInviteCards({
  isOwner,
  invites,
  removedMembers,
  userMap,
}: {
  isOwner: boolean;
  invites: TeamInviteRow[];
  removedMembers: RemovedTeamMemberRow[];
  userMap: TeamMemberMap;
}) {
  return (
    <>
      <SettingsSection id="invite" title="Invite a teammate">
        <InviteMemberForm canInviteAdmin={isOwner} />
      </SettingsSection>
      <PendingInvitesCard invites={invites} userMap={userMap} />
      <RemovedMembersCard removedMembers={removedMembers} userMap={userMap} />
    </>
  );
}
