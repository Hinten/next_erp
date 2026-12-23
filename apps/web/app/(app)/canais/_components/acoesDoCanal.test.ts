import { describe, expect, it, vi } from 'vitest';
import type { Integracao } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

import { acoesDoCanal } from './acoesDoCanal';

const acao = (id: string): ActionConfig<Integracao> => ({ id, label: id, run: vi.fn() });
const ids = (acoes: ActionConfig<Integracao>[]) => acoes.map((a) => a.id);

describe('acoesDoCanal', () => {
  it('⭐ imports, then prices (recalculate before sending), then the delete — however the slots are written', () => {
    expect(
      ids(
        acoesDoCanal({
          excluir: acao('excluir'),
          atualizarPrecos: acao('atualizar'),
          recalcularPrecos: acao('recalcular'),
          importarPedido: acao('pedido'),
          importarAnuncios: acao('anuncios'),
        }),
      ),
    ).toEqual(['anuncios', 'pedido', 'recalcular', 'atualizar', 'excluir']);
  });

  it('skips a slot the channel lacks and one the user may not run', () => {
    expect(
      ids(
        acoesDoCanal({
          importarPedido: null,
          recalcularPrecos: acao('recalcular'),
          excluir: acao('excluir'),
        }),
      ),
    ).toEqual(['recalcular', 'excluir']);
    expect(acoesDoCanal({ recalcularPrecos: null, excluir: null })).toEqual([]);
  });
});
