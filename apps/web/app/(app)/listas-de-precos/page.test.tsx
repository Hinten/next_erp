/**
 * "Recalcular preços" on the price lists table: who gets it and where it goes.
 */
import { render } from '@testing-library/react';
import { PERM } from '@delfrance/auth';
import type { ActionConfig } from '@delfrance/ui';
import type { ListaDePrecos } from '@delfrance/schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MantineTestProvider } from '@/lib/testing/mantine';
import ListasDePrecosPage from './page';

const h = vi.hoisted(() => ({
  actions: [] as ActionConfig<ListaDePrecos>[],
  podeEscrever: true,
  podeExcluir: true,
  push: vi.fn(),
}));

vi.mock('@delfrance/ui', () => ({
  TableView: (props: { actions: ActionConfig<ListaDePrecos>[] }) => {
    h.actions = props.actions;
    return null;
  },
}));
vi.mock('next/navigation', async (importActual) => ({
  ...(await importActual<typeof import('next/navigation')>()),
  useRouter: () => ({ push: h.push }),
}));
vi.mock('@/lib/auth', () => ({
  usePermission: (perm: bigint) => ({ allowed: perm === PERM.produto.write && h.podeEscrever }),
}));
vi.mock('@/lib/auth/savedDeletion', () => ({
  useSavedDeletion: () => ({ allowed: h.podeExcluir, canDeleteNow: () => h.podeExcluir }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));

function renderPage() {
  render(
    <MantineTestProvider>
      <ListasDePrecosPage />
    </MantineTestProvider>,
  );
  return {
    ids: h.actions.map(({ id }) => id),
    recalcular: h.actions.find(({ id }) => id === 'recalcular-precos'),
  };
}

const lista = {
  id: 'lista-1',
  path: 'listaDePrecos/lista-1',
  data: { nome: 'Varejo' } as ListaDePrecos,
};

beforeEach(() => {
  h.podeEscrever = true;
  h.podeExcluir = true;
  h.push.mockReset();
});

describe('"Recalcular preços" on /listas-de-precos', () => {
  it('comes before the delete', () => {
    expect(renderPage().ids).toEqual(['recalcular-precos', 'delete']);
  });

  it('is offered without the delete to whoever may only write', () => {
    h.podeExcluir = false;
    expect(renderPage().ids).toEqual(['recalcular-precos']);
  });

  it('is absent without produto.write', () => {
    h.podeEscrever = false;
    expect(renderPage().ids).toEqual(['delete']);
  });

  it('opens the recalculation screen with the selected lista', () => {
    void renderPage().recalcular?.run([lista]);
    expect(h.push).toHaveBeenCalledExactlyOnceWith('/produtos/recalcular-precos?listaId=lista-1');
  });

  it('works like a plain link with nothing selected, and takes one lista at most', () => {
    const { recalcular } = renderPage();
    expect(recalcular?.requiresSelection).toBeFalsy();
    expect(recalcular?.maxSelection).toBe(1);
    void recalcular?.run([]);
    expect(h.push).toHaveBeenCalledExactlyOnceWith('/produtos/recalcular-precos');
  });
});
