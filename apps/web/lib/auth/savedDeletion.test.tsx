import { fireEvent, render, screen } from '@testing-library/react';
import { useObjectViewSections } from '@delfrance/ui';
import { expect, it, vi } from 'vitest';
import { useEditorDeletion, useSavedDeletion } from './savedDeletion';
import { SavedDeletionProvider } from './SavedDeletionProvider';

const auth = vi.hoisted(() => ({ confirmed: false }));
vi.mock('./useIsSuperUser', () => ({ useIsSuperUser: () => auth.confirmed }));
vi.mock('@delfrance/ui', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/ui')>()),
  useObjectViewSections: vi.fn(),
}));

it('hides saved deletion until confirmation and rejects a previously captured handler after access is lost', () => {
  const remove = vi.fn();
  let confirm: () => void = () => undefined;

  function Controls() {
    const { allowed, canDeleteNow } = useSavedDeletion();
    return allowed ? (
      <button
        onClick={() => {
          confirm = () => {
            if (canDeleteNow()) remove();
          };
        }}
      >
        Delete saved
      </button>
    ) : null;
  }

  auth.confirmed = false;
  const { rerender } = render(
    <SavedDeletionProvider>
      <Controls />
    </SavedDeletionProvider>,
  );
  expect(screen.queryByRole('button')).toBeNull();
  auth.confirmed = true;
  rerender(
    <SavedDeletionProvider>
      <Controls />
    </SavedDeletionProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete saved' }));
  confirm();
  expect(remove).toHaveBeenCalledTimes(1);
  auth.confirmed = false;
  rerender(
    <SavedDeletionProvider>
      <Controls />
    </SavedDeletionProvider>,
  );
  confirm();
  expect(remove).toHaveBeenCalledTimes(1);
});

it('lets a regular user remove a draft row until the editor rebases on a saved row', () => {
  const sections = {
    protectSavedItems: true,
    activeSection: null,
    goToSection: () => {},
    sectionOfField: () => null,
  };
  vi.mocked(useObjectViewSections).mockReturnValue(sections);
  const existing = { title: 'Photo' };
  function Controls({ saved, parentIsDraft }: { saved: boolean; parentIsDraft?: boolean }) {
    const { canRemove, newRow } = useEditorDeletion(parentIsDraft);
    return <output>{String(canRemove(saved ? existing : newRow(existing)))}</output>;
  }
  const { rerender } = render(<Controls saved={false} />);
  expect(screen.getByRole('status').textContent).toBe('true');
  rerender(<Controls saved />);
  expect(screen.getByRole('status').textContent).toBe('false');

  rerender(<Controls saved parentIsDraft />);
  expect(screen.getByRole('status').textContent).toBe('true');

  vi.mocked(useObjectViewSections).mockReturnValue({
    ...sections,
    protectSavedItems: false,
  });
  rerender(<Controls saved />);
  expect(screen.getByRole('status').textContent).toBe('true');
});
