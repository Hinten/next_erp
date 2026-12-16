import { describe, expect, it } from 'vitest';
import { novoPedidoDefaults } from './novoPedidoDefaults';

const data = {
  padrao: true,
  operacaoOuterRef: 'documents/operacao/venda',
  operacaoDevolucaoOuterRef: 'documents/operacao/retorno',
  tabelaNormalOuterRef: 'documents/listaDePrecos/normal',
};
const first = { id: 'first', data };
const other = { id: 'other', data: { ...data, padrao: false } };
const empty = {
  integracaoPedidoOuterRef: null,
  operacaoPedidoOuterRef: null,
  listaDePrecosOuterRef: null,
};

describe('novoPedidoDefaults', () => {
  it.each([true, false])('uses the first default in picker order (ehSaida=%s)', (saida) => {
    const path = saida ? 'operacao/venda' : 'operacao/retorno';
    const ops = [{ ref: { path } }];
    for (const rows of [
      [other, first],
      [other, first, { id: 'second', data }],
    ]) {
      expect(novoPedidoDefaults(rows, saida, ops)).toEqual({
        integracaoPedidoOuterRef: 'documents/integracao/first',
        operacaoPedidoOuterRef: `documents/${path}`,
        listaDePrecosOuterRef: data.tabelaNormalOuterRef,
      });
    }
    expect(novoPedidoDefaults([other], saida, ops)).toEqual(empty);
  });

  it('leaves missing or direction-incompatible settings blank', () => {
    expect(
      novoPedidoDefaults([first], false, [{ ref: { path: 'operacao/venda' } }])
        .operacaoPedidoOuterRef,
    ).toBeNull();
    expect(
      novoPedidoDefaults(
        [{ id: 'first', data: { ...data, operacaoOuterRef: null, tabelaNormalOuterRef: null } }],
        true,
        [],
      ),
    ).toEqual({
      ...empty,
      integracaoPedidoOuterRef: 'documents/integracao/first',
    });
  });
});
