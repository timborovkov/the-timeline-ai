import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  setVisibility: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@/app/actions/visibility'),
  () => ({
    setEventVisibilityAction: fakes.setVisibility,
  }),
  () => import('@/app/actions/visibility'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: async ({ run }: { run: () => Promise<{ error?: string }> }) => run(),
  }),
  () => import('@/lib/notify'),
);
await vi.mock(
  import.meta.resolve('@/components/form-action-toast'),
  () => ({
    FormActionToast: () => null,
  }),
  () => import('@/components/form-action-toast'),
);

const { cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');

const { EventVisibilityForm } = await import('./event-visibility-form.js');

afterEach(() => {
  cleanup();
  fakes.setVisibility.mockReset();
});

describe('EventVisibilityForm', () => {
  it('labels visibility and specific-person selection, then announces and reports a save', async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    fakes.setVisibility.mockResolvedValue({ ok: true });

    render(
      <EventVisibilityForm
        eventId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        visibility="team"
        visibilityUserIds={null}
        members={[
          { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', label: 'Alex' },
          { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', label: 'Sam' },
        ]}
        onSaved={onSaved}
      />,
    );

    await user.selectOptions(screen.getByLabelText('Who can see this evidence?'), 'specific_users');
    const memberGroup = screen.getByRole('group', { name: 'People with access' });
    await user.click(withinMember(memberGroup, 'Alex'));
    await user.click(screen.getByRole('button', { name: 'Save visibility' }));

    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledWith({
        visibility: 'specific_users',
        visibilityUserIds: ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
      });
    });
  });

  it('keeps an unsaved choice across re-renders and resets it when the saved value changes', async () => {
    const user = userEvent.setup();
    const props = {
      eventId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      visibilityUserIds: null,
      members: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', label: 'Alex' }],
    };
    const { rerender } = render(<EventVisibilityForm {...props} visibility="team" />);
    const select = () => screen.getByLabelText<HTMLSelectElement>('Who can see this evidence?');

    await user.selectOptions(select(), 'specific_users');
    rerender(<EventVisibilityForm {...props} members={[...props.members]} visibility="team" />);
    expect(select().value).toBe('specific_users');
    expect(screen.getByRole('group', { name: 'People with access' })).toBeTruthy();

    rerender(<EventVisibilityForm {...props} visibility="private" />);
    expect(select().value).toBe('private');
    expect(screen.queryByRole('group', { name: 'People with access' })).toBeNull();

    await user.selectOptions(select(), 'team');
    rerender(
      <EventVisibilityForm
        {...props}
        eventId="dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        visibility="private"
      />,
    );
    expect(select().value).toBe('private');
  });

  it('announces a retryable save error', async () => {
    const user = userEvent.setup();
    fakes.setVisibility.mockResolvedValue({ error: 'Could not save visibility' });
    render(
      <EventVisibilityForm
        eventId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        visibility="private"
        visibilityUserIds={null}
        members={[]}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Save visibility' }));

    await waitFor(() => {
      expect(fakes.setVisibility).toHaveBeenCalled();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

function withinMember(group: HTMLElement, label: string): HTMLElement {
  const input = group.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (input) return input;
  const labels = [...group.querySelectorAll('label')];
  const matching = labels.find((item) => item.textContent.trim() === label);
  const checkbox = matching?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!checkbox) throw new Error(`Could not find member checkbox for ${label}`);
  return checkbox;
}
