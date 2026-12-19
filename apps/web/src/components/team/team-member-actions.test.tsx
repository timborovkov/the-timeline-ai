import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  changeMemberRoleAction: vi.fn(),
  removeMemberAction: vi.fn(),
  resendInviteAction: vi.fn(),
  revokeInviteAction: vi.fn(),
  refresh: vi.fn(),
  notifyAction: vi.fn(async ({ run }: { run: () => Promise<{ error?: string }> }) => run()),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ refresh: fakes.refresh }),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/teams'),
  () => fakes,
  () => import('@/app/actions/teams'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: (options: { run: () => Promise<{ error?: string }> }) =>
      fakes.notifyAction(options),
  }),
  () => import('@/lib/notify'),
);

const { cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');

const { MemberRoleForm, PendingInviteActions, RemoveMemberForm } =
  await import('../team/team-member-actions.js');

beforeEach(() => {
  vi.clearAllMocks();
  fakes.changeMemberRoleAction.mockResolvedValue({});
  fakes.removeMemberAction.mockResolvedValue({});
  fakes.resendInviteAction.mockResolvedValue({});
  fakes.revokeInviteAction.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
});

describe('MemberRoleForm', () => {
  it('names the role control and saves immediately on change', async () => {
    const user = userEvent.setup();
    render(<MemberRoleForm memberLabel="Ada Lovelace" memberRole="member" userId="member-1" />);

    const control = screen.getByLabelText<HTMLSelectElement>('Role for Ada Lovelace');
    expect(control.value).toBe('member');
    expect(screen.queryByRole('button', { name: 'Save role' })).toBeNull();

    await user.selectOptions(control, 'admin');
    await waitFor(() => {
      expect(fakes.changeMemberRoleAction).toHaveBeenCalledOnce();
    });
  });

  it('does not treat a permission failure as a successful role update', async () => {
    const user = userEvent.setup();
    fakes.changeMemberRoleAction.mockResolvedValue({ error: 'Only owners can change roles' });
    render(<MemberRoleForm memberLabel="Ada Lovelace" memberRole="member" userId="member-1" />);

    await user.selectOptions(screen.getByLabelText('Role for Ada Lovelace'), 'admin');

    await waitFor(() => {
      expect(fakes.changeMemberRoleAction).toHaveBeenCalledOnce();
    });
    expect(await fakes.notifyAction.mock.results[0]?.value).toEqual({
      error: 'Only owners can change roles',
    });
    expect(fakes.refresh).not.toHaveBeenCalled();
    expect(screen.getByLabelText<HTMLSelectElement>('Role for Ada Lovelace').value).toBe('member');
  });
});

it('offers the copy control only after a fresh invite link is returned', async () => {
  const user = userEvent.setup();
  fakes.resendInviteAction.mockResolvedValue({
    inviteUrl: 'https://timeline.test/accept-invite/synthetic',
  });
  render(<PendingInviteActions inviteEmail="ada@example.com" inviteId="invite-1" />);
  expect(screen.queryByRole('button', { name: 'Copy fresh invite link' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Resend invite' }));
  expect(await screen.findByRole('button', { name: 'Copy fresh invite link' })).toBeTruthy();
});

describe('destructive team member actions', () => {
  it('keeps focus and prevents removal until the keyboard confirmation is accepted', async () => {
    const user = userEvent.setup();
    render(<RemoveMemberForm memberLabel="Ada Lovelace" userId="member-1" />);

    const remove = screen.getByRole('button', { name: 'Remove member' });
    remove.focus();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('heading', { name: 'Remove Ada Lovelace?' })).toBeTruthy();
    expect(
      screen.getByText(
        'Ada Lovelace will lose access to this team. You can review removed members below.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove member' })).toBeTruthy();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(remove);
    expect(fakes.removeMemberAction).not.toHaveBeenCalled();

    await user.click(remove);
    const dialog = screen.getByRole('dialog');
    const confirm = screen
      .getAllByRole('button', { name: 'Remove member' })
      .find((button) => dialog.contains(button));
    expect(confirm).toBeTruthy();
    if (!confirm) throw new Error('Expected the remove confirmation button');
    await user.click(confirm);

    await waitFor(() => {
      expect(fakes.removeMemberAction).toHaveBeenCalledOnce();
    });
    const formData = fakes.removeMemberAction.mock.calls[0]?.[0] as FormData;
    expect(formData.get('userId')).toBe('member-1');
  });

  it('makes invite recovery and revocation explicit before revoking the link', async () => {
    const user = userEvent.setup();
    render(<PendingInviteActions inviteEmail="ada@example.com" inviteId="invite-1" />);

    expect(screen.getByRole('button', { name: 'Resend invite' })).toBeTruthy();
    const revoke = screen.getByRole('button', { name: 'Revoke invite' });
    await user.click(revoke);

    expect(
      screen.getByRole('heading', { name: 'Revoke invite for ada@example.com?' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'The current invite link will stop working. You can create a new invite later.',
      ),
    ).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(fakes.revokeInviteAction).not.toHaveBeenCalled();
  });
});
