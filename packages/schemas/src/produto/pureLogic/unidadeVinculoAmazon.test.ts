/**
 * The Amazon unit rule, moved unchanged from `apps/amazon` (master plan step 11): the holder
 * (the kit-member hop), the unit a dono stands for, and refusal 4, each guard with its
 * near-miss. The answers the move must NOT change are pinned too: a number `filhoUnicoId`, a
 * `paiId` of `''`, and a family of one variation. The app's suite pins that its old names are
 * these very functions (`decisaoVinculoAmazon.test.ts`).
 */
import { describe, expect, it } from 'vitest';

import * as barrel from '../../index';
import { naoDocId } from '../../shared/outerRef';
import { FORMA_RAIZ_ERP, formaDaRaizErp } from './familia';
import { unidadeVendavelDaRaiz } from './skuExato';
import {
  CAMPOS_UNIDADE_DO_DONO_AMAZON,
  LIMITE_FILHOS_UNIDADE_AMAZON,
  detentorDoMembroDeKitVinculoAmazon,
  passoDoDetentorVinculoAmazon,
  unidadeComVariacoesAmazon,
  unidadeDoDonoAmazon,
} from './unidadeVinculoAmazon';

/** A kit root K whose sole member is KM. */
const KIT = { ehKit: true, paiId: null, filhoUnicoId: 'KM' };

describe('the root entry', () => {
  it('exports every name of the rule, as the very same object', () => {
    expect(barrel.unidadeDoDonoAmazon).toBe(unidadeDoDonoAmazon);
    expect(barrel.passoDoDetentorVinculoAmazon).toBe(passoDoDetentorVinculoAmazon);
    expect(barrel.detentorDoMembroDeKitVinculoAmazon).toBe(detentorDoMembroDeKitVinculoAmazon);
    expect(barrel.unidadeComVariacoesAmazon).toBe(unidadeComVariacoesAmazon);
    expect(barrel.CAMPOS_UNIDADE_DO_DONO_AMAZON).toBe(CAMPOS_UNIDADE_DO_DONO_AMAZON);
    expect(barrel.LIMITE_FILHOS_UNIDADE_AMAZON).toBe(LIMITE_FILHOS_UNIDADE_AMAZON);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  the holder                                */
/* -------------------------------------------------------------------------- */

describe('★ the holder', () => {
  it('a plain family-of-one root ⇒ its member, with no read', () => {
    expect(passoDoDetentorVinculoAmazon('R', { paiId: null, filhoUnicoId: 'M' })).toEqual({
      tipo: 'detentor',
      detentorId: 'M',
    });
  });

  it('a kit root ⇒ itself, with no read', () => {
    expect(
      passoDoDetentorVinculoAmazon('K', { ehKit: true, paiId: null, filhoUnicoId: 'KM' }),
    ).toEqual({ tipo: 'detentor', detentorId: 'K' });
  });

  it('a plain member ⇒ itself, with no read; NEAR-MISS: a picked kit with a parent asks for ONE read', () => {
    expect(passoDoDetentorVinculoAmazon('M', { paiId: 'R' })).toEqual({
      tipo: 'detentor',
      detentorId: 'M',
    });
    expect(passoDoDetentorVinculoAmazon('KM', { ehKit: true, paiId: 'K' })).toEqual({
      tipo: 'ler-pai',
      paiId: 'K',
    });
  });

  it('NEAR-MISS: a picked produto whose kit flag is not exactly true asks for no read', () => {
    expect(passoDoDetentorVinculoAmazon('KM', { ehKit: 'true', paiId: 'K' })).toEqual({
      tipo: 'detentor',
      detentorId: 'KM',
    });
  });

  it.each([
    ['itself', 'K'],
    ['an empty id', ''],
    ['a PATH, which no document id can be', 'produtos/x'],
    ['a relative name', '..'],
  ])('★ NEAR-MISS a kit whose `paiId` is %s ⇒ itself, with no read', (_nome, paiId) => {
    expect(passoDoDetentorVinculoAmazon('K', { ehKit: true, paiId })).toEqual({
      tipo: 'detentor',
      detentorId: 'K',
    });
  });

  it('★ the kit sole member picked ⇒ the kit root', () => {
    const raw = { ehKit: true, paiId: 'K' };
    expect(
      detentorDoMembroDeKitVinculoAmazon('KM', raw, 'K', {
        ehKit: true,
        paiId: null,
        filhoUnicoId: 'KM',
      }),
    ).toBe('K');
  });

  it.each<[string, Record<string, unknown> | null]>([
    ['a kit-variation child of a family of two (no filhoUnicoId)', { ehKit: true, paiId: null }],
    ['a kit parent whose sole member is ANOTHER produto', { ehKit: true, filhoUnicoId: 'X' }],
    ['a NON-kit parent naming it as its sole member', { filhoUnicoId: 'KM' }],
    [
      'a parent whose kit flag is not exactly true',
      { ehKit: 'true', paiId: null, filhoUnicoId: 'KM' },
    ],
    ['a kit parent that is itself a child', { ehKit: true, paiId: 'P', filhoUnicoId: 'KM' }],
    ['the parent gone', null],
  ])('NEAR-MISS: %s ⇒ itself', (_nome, pai) => {
    expect(detentorDoMembroDeKitVinculoAmazon('KM', { ehKit: true, paiId: 'K' }, 'K', pai)).toBe(
      'KM',
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                          the unit a dono stands for                         */
/* -------------------------------------------------------------------------- */

describe('★ the unit a dono stands for', () => {
  it('a family-of-one root ⇒ its member; a kit ⇒ itself', () => {
    expect(unidadeDoDonoAmazon('R', { paiId: null, filhoUnicoId: 'M' })).toBe('M');
    expect(unidadeDoDonoAmazon('K', KIT)).toBe('K');
  });

  it.each<[string, Record<string, unknown>]>([
    ['a plain produto', {}],
    ['a child', { paiId: 'R' }],
    ['a root with an empty pointer', { paiId: null, filhoUnicoId: '' }],
    [
      '★ a "root" whose paiId is the empty string (has a parent, pinned)',
      { paiId: '', filhoUnicoId: 'M' },
    ],
  ])('NEAR-MISS: %s ⇒ itself', (_nome, raw) => {
    expect(unidadeDoDonoAmazon('R', raw)).toBe('R');
  });

  it('the same answer as unidadeVendavelDaRaiz on every shape', () => {
    const formas: { ehKit?: unknown; paiId?: string | null; filhoUnicoId?: string | null }[] = [
      {},
      { paiId: 'R' },
      { paiId: null, filhoUnicoId: 'M' },
      { paiId: '', filhoUnicoId: 'M' },
      KIT,
      { ehKit: 'true', paiId: null, filhoUnicoId: 'KM' },
    ];
    for (const raw of formas) {
      const familia = { id: 'R', paiId: raw.paiId, filhoUnicoId: raw.filhoUnicoId };
      expect(unidadeDoDonoAmazon('R', raw), JSON.stringify(raw)).toBe(
        unidadeVendavelDaRaiz({ ehKit: raw.ehKit === true, produtoId: 'R', familia }),
      );
    }
  });

  it('reads exactly CAMPOS_UNIDADE_DO_DONO_AMAZON: a doc masked to them answers the same; NEAR-MISS a mask without filhoUnicoId does not', () => {
    expect(CAMPOS_UNIDADE_DO_DONO_AMAZON).toEqual(['ehKit', 'paiId', 'filhoUnicoId']);
    const inteiro = { paiId: null, filhoUnicoId: 'M', nome: 'Produto', sku: 'SKU-1' };
    const mascarar = (campos: readonly string[]) =>
      Object.fromEntries(Object.entries(inteiro).filter(([k]) => campos.includes(k)));
    expect(unidadeDoDonoAmazon('R', mascarar(CAMPOS_UNIDADE_DO_DONO_AMAZON))).toBe(
      unidadeDoDonoAmazon('R', inteiro),
    );
    expect(unidadeDoDonoAmazon('R', mascarar(['ehKit', 'paiId']))).toBe('R');
  });

  it('★ a family of one VARIATION ⇒ its member, like a plain family of one (pinned); NEAR-MISS a family of two ⇒ the root itself', () => {
    const raiz = { id: 'R', paiId: null, filhoUnicoId: 'M' };
    const membro = { id: 'M', paiId: 'R', grupoDeVariacoesUid: ['g1'] };
    expect(formaDaRaizErp({ raiz, membro, contagemDeFilhos: 1 })).toBe(
      FORMA_RAIZ_ERP.familiaDeUmaVariacao,
    );
    expect(unidadeDoDonoAmazon('R', raiz)).toBe('M');

    const raizDeDois = { id: 'R', paiId: null, filhoUnicoId: null };
    expect(formaDaRaizErp({ raiz: raizDeDois, membro: null, contagemDeFilhos: 2 })).toBe(
      FORMA_RAIZ_ERP.familiaDeMuitas,
    );
    expect(unidadeDoDonoAmazon('R', raizDeDois)).toBe('R');
  });

  it('★ a NUMBER filhoUnicoId comes back as the number, which no document id can be (pinned: callers check naoDocId); NEAR-MISS a string comes back as the string', () => {
    const numero: unknown = unidadeDoDonoAmazon('R', { paiId: null, filhoUnicoId: 7 });
    expect(numero).toBe(7);
    expect(naoDocId(numero)).toBe(true);
    const texto: unknown = unidadeDoDonoAmazon('R', { paiId: null, filhoUnicoId: 'M' });
    expect(texto).toBe('M');
    expect(naoDocId(texto)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  refusal 4                                 */
/* -------------------------------------------------------------------------- */

describe('★ refusal 4: a unit with variations', () => {
  it('no child ⇒ false; NEAR-MISS: one child of a non-kit unit ⇒ true', () => {
    expect(unidadeComVariacoesAmazon('P', { raw: {}, filhosIds: [] })).toBe(false);
    expect(unidadeComVariacoesAmazon('P', { raw: {}, filhosIds: ['F'] })).toBe(true);
  });

  it('a kit root whose one child is its filhoUnicoId ⇒ false; NEAR-MISS: two children of that kit ⇒ true', () => {
    expect(unidadeComVariacoesAmazon('K', { raw: KIT, filhosIds: ['KM'] })).toBe(false);
    // An absent paiId is no parent, as null is.
    const { paiId: _p, ...kitSemPaiId } = KIT;
    expect(unidadeComVariacoesAmazon('K', { raw: kitSemPaiId, filhosIds: ['KM'] })).toBe(false);
    expect(unidadeComVariacoesAmazon('K', { raw: KIT, filhosIds: ['KM', 'X'] })).toBe(true);
  });

  it.each<[string, Record<string, unknown>, readonly string[]]>([
    ['a kit whose one child is ANOTHER produto', KIT, ['X']],
    ['a kit with no pointer', { ehKit: true, paiId: null }, ['KM']],
    ['a kit whose pointer is not a string', { ...KIT, filhoUnicoId: 7 }, ['KM']],
    ['a kit that is itself a child', { ...KIT, paiId: 'P' }, ['KM']],
    ['a kit whose paiId is the empty string', { ...KIT, paiId: '' }, ['KM']],
    ['a NON-kit root naming its one child', { paiId: null, filhoUnicoId: 'KM' }, ['KM']],
    ['a kit flag that is not exactly true', { ...KIT, ehKit: 'true' }, ['KM']],
  ])('NEAR-MISS: %s ⇒ true (fail closed)', (_nome, raw, filhosIds) => {
    expect(unidadeComVariacoesAmazon('K', { raw, filhosIds })).toBe(true);
  });

  it('★ the seek limit is two: one child and many must read apart (NEAR-MISS: a seek cut at one hides the second child)', () => {
    expect(LIMITE_FILHOS_UNIDADE_AMAZON).toBe(2);
    const filhos = ['KM', 'X'];
    expect(
      unidadeComVariacoesAmazon('K', {
        raw: KIT,
        filhosIds: filhos.slice(0, LIMITE_FILHOS_UNIDADE_AMAZON),
      }),
    ).toBe(true);
    expect(unidadeComVariacoesAmazon('K', { raw: KIT, filhosIds: filhos.slice(0, 1) })).toBe(false);
  });
});
