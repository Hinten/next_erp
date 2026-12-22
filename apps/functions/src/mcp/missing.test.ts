import { expect, it } from 'vitest';
import { TIPO_VARIACAO } from '@delfrance/schemas';
import { missingFromProduct } from './missing';

const complete = {
  depois: {
    gtin: '7891234567895',
    custo: 10,
    categoriaProdutoOuterRef: 'documents/categorias/c',
    pesoBrutoKg: 1,
    pesoLiquidoKg: 1,
    alturaCm: 1,
    larguraCm: 1,
    profundidadeCm: 1,
    extraData: { descricao: 'Texto', marca: 'Marca' },
  },
  fotos: { after: [{}] },
  grupos: [],
};

it('lists nothing for a complete product and names each gap otherwise', () => {
  expect(missingFromProduct(complete, [])).toEqual([]);
  const bare = missingFromProduct({ depois: { nome: 'X' } }, []);
  expect(bare.map((line) => line.split(':')[0])).toEqual([
    'fotos',
    'extraData.descricao',
    'extraData.marca',
    'categoriaId',
    'custo',
    'peso e embalagem',
    'gtin',
  ]);
});

it('asks a family for the GTIN of each variation and a size chart only when it has sizes', () => {
  const family = {
    ...complete,
    depois: { ...complete.depois, gtin: null },
    grupos: [{ grupoId: 'g' }],
    variacoes: [
      { produtoId: 'a', depois: { sku: 'A', gtin: '7891234567895' } },
      { produtoId: 'b', depois: { sku: 'B', gtin: null } },
    ],
  };
  expect(missingFromProduct(family, [TIPO_VARIACAO.cor])).toEqual([
    'detalhesVariacoes[].gtin: sem GTIN em B.',
  ]);
  expect(missingFromProduct(family, [TIPO_VARIACAO.tamanho])).toHaveLength(2);
  expect(
    missingFromProduct({ ...family, tabelaMedidas: { nome: 'T' } }, [TIPO_VARIACAO.tamanho]),
  ).toHaveLength(1);
});

it('never asks a kit for what its components determine', () => {
  const { custo: _custo, pesoBrutoKg: _peso, ...rest } = complete.depois;
  expect(missingFromProduct({ ...complete, depois: { ...rest, ehKit: true } }, [])).toEqual([]);
  expect(missingFromProduct({ ...complete, depois: rest }, [])).toHaveLength(2);
});
