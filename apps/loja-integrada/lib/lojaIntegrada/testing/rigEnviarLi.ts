/**
 * An Enviar end to end, **for tests only** (the `fakeDb.ts` rule: nothing outside a `*.test.ts`
 * imports this) — master plan step 11. The ERP side of the family the store of `lojaAnuncioLi.ts`
 * holds: the root `prod-pai` (SKU `SKU-A`) and its variation `prod-filho-1` (`SKU-A-1`), linked for
 * `conta-1` to 500 and 501, with the values `paiNaLojaLi` and `filhoNaLojaLi` show, so an
 * Enviar over an untouched family changes nothing. Every value is invented.
 */
import { type FichaAnuncioLi, varianteFakePath } from '@delfrance/schemas';

import type { DocData, FakeDb } from './fakeDb';
import { seedConta } from './fixtures';
import { GRADE_ANUNCIO_LI, ID_FILHO_ANUNCIO_LI, ID_PAI_ANUNCIO_LI } from './lojaAnuncioLi';
import { seedLinkFilho } from './reconcileEstoqueLi';

export const CONTA_ENVIAR_LI = 'conta-1';
export const RAIZ_ENVIAR_LI = 'prod-pai';
export const FILHO_ENVIAR_LI = 'prod-filho-1';
export const GRUPO_ENVIAR_LI = 'grupo-1';

/** The card that repeats the store's main product. */
export const FICHA_ENVIAR_LI: FichaAnuncioLi = {
  categorias: [1],
  marca: 1,
  destaque: false,
  usado: false,
  descricao: null,
};

export interface OpcoesFamiliaEnviarLi {
  /** Over the root's document. */
  readonly raiz?: DocData;
  /** Over the variation's document. */
  readonly filho?: DocData;
  /** The root's own description; `null`: no extra document. */
  readonly descricao?: string | null;
}

/** The ERP family, its links, its grupo and the root's description. */
export function seedFamiliaEnviarLi(db: FakeDb, o: OpcoesFamiliaEnviarLi = {}): void {
  seedConta(db, CONTA_ENVIAR_LI);
  db.seed(`produtos/${RAIZ_ENVIAR_LI}`, {
    sku: 'SKU-A',
    nome: 'Produto 500',
    paiId: null,
    pesoBrutoKg: 0.2,
    alturaCm: 10,
    larguraCm: 12,
    profundidadeCm: 14,
    ...o.raiz,
  });
  db.seed(`produtos/${FILHO_ENVIAR_LI}`, {
    sku: 'SKU-A-1',
    nome: 'Produto 501',
    paiId: RAIZ_ENVIAR_LI,
    ordem: 1,
    variacoesUid: [varianteFakePath(GRUPO_ENVIAR_LI, 'var-1')],
    integracoesComProduto: [CONTA_ENVIAR_LI],
    ...o.filho,
  });
  seedLinkFilho(db, RAIZ_ENVIAR_LI, 'link-500', CONTA_ENVIAR_LI, ID_PAI_ANUNCIO_LI, {
    paiProdutoIntegradaId: null,
  });
  seedLinkFilho(db, FILHO_ENVIAR_LI, 'link-501', CONTA_ENVIAR_LI, ID_FILHO_ANUNCIO_LI, {
    paiProdutoIntegradaId: ID_PAI_ANUNCIO_LI,
  });
  db.seed(`grupoDeVariacoes/${GRUPO_ENVIAR_LI}`, {
    nome: 'Cor',
    variacoes: [{ id: 'var-1', nome: 'Azul' }],
    linksVariacoesli: [
      {
        name: null,
        grade_id: GRADE_ANUNCIO_LI,
        integracaoLiId: CONTA_ENVIAR_LI,
        variationOptions: [
          {
            li_option_id: ID_FILHO_ANUNCIO_LI,
            li_option_name: null,
            arakene_variation_id: ['var-1'],
          },
        ],
      },
    ],
  });
  const descricao = o.descricao === undefined ? '<p>texto</p>' : o.descricao;
  if (descricao !== null) {
    db.seed(`produtos/${RAIZ_ENVIAR_LI}/extraData/singleton`, { descricao });
  }
}
