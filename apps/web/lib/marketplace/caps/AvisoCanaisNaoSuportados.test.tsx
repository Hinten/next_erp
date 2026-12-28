import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { INTEGRACAO_TIPO, type Integracao } from '@delfrance/schemas';
import type { IntegracoesStatus } from '@/lib/data/useIntegracoes';
import { MantineTestProvider } from '@/lib/testing/mantine';

import type { PushAlvo } from '../push/types';
import {
  AvisoCanaisNaoSuportados,
  type AvisoCanaisNaoSuportadosProps,
} from './AvisoCanaisNaoSuportados';
import { suporteAnuncioStatusDoCanal } from '../anuncioStatus/registry';
import { suporteEstoqueDoCanal } from '../estoque/registry';

/** Only the fields the warning reads; the full schema is large. */
function integracao(over: Partial<Integracao>): Integracao {
  return { nome: 'Canal', tipo: INTEGRACAO_TIPO.mercadoLivre, ativo: true, ...over } as Integracao;
}

const alvo = (ids: string[]): PushAlvo => ({
  produtoId: 'p1',
  produtoNome: 'Camiseta',
  integracoesComProduto: ids,
});

function renderAviso(
  alvos: readonly PushAlvo[],
  entries: Array<[string, Integracao]>,
  status: IntegracoesStatus = 'success',
  operacao: Pick<AvisoCanaisNaoSuportadosProps, 'acao' | 'veredito'> = {
    acao: 'estoque',
    veredito: suporteEstoqueDoCanal,
  },
) {
  return render(
    <MantineTestProvider>
      <AvisoCanaisNaoSuportados
        {...operacao}
        alvos={alvos}
        byId={new Map(entries)}
        status={status}
      />
    </MantineTestProvider>,
  );
}

describe('AvisoCanaisNaoSuportados', () => {
  it('names each unsupported conta and the reason', () => {
    renderAviso(
      [alvo(['amz-1'])],
      [['amz-1', integracao({ nome: 'Amazon BR', tipo: INTEGRACAO_TIPO.amazon })]],
      'success',
      { acao: 'anuncioStatus', veredito: suporteAnuncioStatusDoCanal },
    );
    // The title the absence assertions below key off — asserted here so they
    // cannot pass vacuously against a phrase this component never renders.
    expect(screen.getByText(/serão pulados/)).toBeTruthy();
    expect(screen.getByText(/Amazon BR/)).toBeTruthy();
    // Amazon's Phase 0 survey says it CAN pause a listing; the warning must say the
    // channel is not built here, not "nobody checked". The pause registry is asked,
    // because the stock one opened Amazon ahead of its caps flip. That flip
    // re-points this example; the arm itself is pinned table-free in
    // `suporteCanal.test.ts`.
    expect(screen.getByText(/ainda não foi implementado/)).toBeTruthy();
  });

  it('gives an unsurveyed channel the OTHER reason, word for word', () => {
    // The near-miss for the sentence above: same "pulado" verdict, different
    // reason. Magalu has had no Phase 0 survey, so the honest sentence is that
    // nobody has checked — never that Magalu cannot.
    renderAviso(
      [alvo(['magalu-1'])],
      [['magalu-1', integracao({ nome: 'Magalu BR', tipo: INTEGRACAO_TIPO.magalu })]],
    );
    expect(screen.getByText(/Magalu BR/)).toBeTruthy();
    expect(screen.getByText(/ainda não foi verificado/)).toBeTruthy();
    expect(screen.queryByText(/não oferece/)).toBeNull();
  });

  it('says nothing when every conta in the selection is supported', () => {
    // Loja Integrada and Amazon through the stock-only release (`../estoque/registry.ts`).
    renderAviso(
      [alvo(['ml-1', 'li-1', 'amz-1'])],
      [
        ['ml-1', integracao({ nome: 'Loja ML', tipo: INTEGRACAO_TIPO.mercadoLivre })],
        ['li-1', integracao({ nome: 'Loja LI', tipo: INTEGRACAO_TIPO.lojaIntegrada })],
        ['amz-1', integracao({ nome: 'Loja Amazon', tipo: INTEGRACAO_TIPO.amazon })],
      ],
    );
    expect(screen.queryByText(/serão pulados/)).toBeNull();
  });

  it('lists one line per conta, not one per tipo', () => {
    // Two Magalu accounts are two things the operator has to act on, and
    // the conta name is the only handle they have on either.
    renderAviso(
      [alvo(['s1', 's2'])],
      [
        ['s1', integracao({ nome: 'Magalu BR', tipo: INTEGRACAO_TIPO.magalu })],
        ['s2', integracao({ nome: 'Magalu SP', tipo: INTEGRACAO_TIPO.magalu })],
      ],
    );
    expect(screen.getByText(/Magalu BR/)).toBeTruthy();
    expect(screen.getByText(/Magalu SP/)).toBeTruthy();
  });

  it('dedupes a conta named by several selected produtos', () => {
    renderAviso(
      [alvo(['s1']), { ...alvo(['s1']), produtoId: 'p2' }],
      [['s1', integracao({ nome: 'Magalu BR', tipo: INTEGRACAO_TIPO.magalu })]],
    );
    expect(screen.getAllByText(/Magalu BR/)).toHaveLength(1);
  });

  /**
   * ⚠️ The near-miss that matters most. `byId` is empty in three very different
   * situations and only `status` tells them apart — a failed read (a user
   * without `PERM.integracao.read` gets `permission-denied`) must NOT be
   * rendered as "this channel is not supported".
   */
  it.each(['pending', 'error'] as const)('renders nothing while status is %s', (status) => {
    renderAviso([alvo(['shopee-1'])], [], status);
    expect(screen.queryByText(/serão pulados/)).toBeNull();
    expect(screen.queryByText(/Shopee/)).toBeNull();
  });

  it('stays silent about a conta id the collection does not hold', () => {
    // That is the run's own "Integração não encontrada" row, and claiming a
    // capability verdict about a document nobody read would be inventing one.
    renderAviso([alvo(['sumiu'])], []);
    expect(screen.queryByText(/serão pulados/)).toBeNull();
  });
});
