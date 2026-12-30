import { afterEach, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RecordAbsenceAlert } from '@delfrance/ui';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { recoveryHref } from '../../_recovery/recovery-url';
import { RecordRecoveryProvider } from './RecordRecoveryProvider';

afterEach(() => window.history.replaceState(null, '', '/'));

it('offers the recovery page, which returns to the record', () => {
  window.history.replaceState(null, '', '/produtos/x1/editar?aba=2');
  render(
    <MantineTestProvider>
      <RecordRecoveryProvider>
        <RecordAbsenceAlert presence="missing" />
      </RecordRecoveryProvider>
    </MantineTestProvider>,
  );
  expect(
    screen.getByRole('link', { name: 'Limpar o cache e recarregar' }).getAttribute('href'),
  ).toBe(recoveryHref('/produtos/x1/editar?aba=2'));
});
