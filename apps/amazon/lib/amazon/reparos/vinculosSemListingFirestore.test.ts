/**
 * The I/O half of `vinculos:apagar-sem-listing` on the counting fake db: the plan
 * reads one family by its root's SKU, trusts Amazon's 404s only after a control
 * SKU was found, and writes nothing; the delete copies each doc before it goes,
 * under the stamp of the read it copied.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { type ListingAmazon, MARKETPLACE_ID_BR } from '@delfrance/integrations-amazon-sp-api';

import type { LeituraSkuListingsAmazon } from '../listings/leituraLoteListings';
import { FakeDb, asDb, grpc } from '../testing/fakeDb';
import { DECISAO_VINCULO_SEM_LISTING_AMAZON as D } from './vinculosSemListing';
import {
  ControleSemListingError,
  DESFECHO_VINCULO_SEM_LISTING_AMAZON as F,
  FamiliaAmazonInvalidaError,
  SKUS_DE_CONTROLE_AMAZON,
  apagarVinculosSemListingAmazon,
  planejarVinculosSemListingAmazon,
} from './vinculosSemListingFirestore';

const CONTA = 'conta-reparo';
const CANONICA = `documents/integracao/${CONTA}`;

let db: FakeDb;
let pedidos: string[][];
/** What happened, in order: every copy and every outcome. */
let diario: string[];
let copias: Record<string, unknown>[];

beforeEach(() => {
  db = new FakeDb();
  pedidos = [];
  diario = [];
  copias = [];
});

function produto(id: string, paiId: string | null = null): void {
  db.seed(`produtos/${id}`, { nome: `Produto ${id}`, paiId });
}

function vinculo(produtoId: string, sku: unknown, extra: Record<string, unknown> = {}): string {
  const caminho = `produtos/${produtoId}/prodAmazon/l-${produtoId}`;
  db.seed(caminho, { contaAmazonOuterRef: CANONICA, sku, asin: null, name: 'n', ...extra });
  return caminho;
}

const lido = (leitura: ListingAmazon | 'nao-listado'): LeituraSkuListingsAmazon => ({
  tipo: 'lido',
  leitura,
  confirmadoPorGet: true,
});
const VIVO = lido({
  sku: 'x',
  summaries: [{ marketplaceId: MARKETPLACE_ID_BR, asin: 'B1', status: ['BUYABLE'] }],
});

/** Every SKU answers `nao-listado` except those in `vivos`. */
function planejar(vivos: readonly string[], familias: readonly string[] = ['PAI']) {
  return planejarVinculosSemListingAmazon(
    asDb(db),
    { contaId: CONTA, familias },
    {
      agora: () => 7_000_000,
      lerListings: (skus) => {
        pedidos.push([...skus]);
        return Promise.resolve(
          new Map(skus.map((s) => [s, vivos.includes(s) ? VIVO : lido('nao-listado')])),
        );
      },
    },
  );
}

function apagar(plano: Awaited<ReturnType<typeof planejar>>): Promise<void> {
  return apagarVinculosSemListingAmazon(asDb(db), plano, {
    aoCopiar: (v, dados) => {
      diario.push(`copia ${v.sku}`);
      copias.push({ ...dados });
    },
    aoDesfecho: (v, desfecho) => diario.push(`${desfecho} ${v.sku}`),
  });
}

/** A dead family of two children, and one live listing of the conta (the control). */
function familiaMorta(): { a: string; b: string; pai: string } {
  produto('raiz');
  produto('fa', 'raiz');
  produto('fb', 'raiz');
  produto('vivo');
  vinculo('vivo', 'VIVO');
  return { a: vinculo('fa', 'A'), b: vinculo('fb', 'B'), pai: vinculo('raiz', 'PAI') };
}

describe('planejarVinculosSemListingAmazon', () => {
  it('★ plans the family alone, children before the root, and writes nothing', async () => {
    familiaMorta();
    vinculo('de-outra-conta', 'PAI', { contaAmazonOuterRef: 'documents/integracao/outra' });
    // A step-11 draft of the same conta under a member: no SKU, never touched.
    db.seed(`produtos/fa/prodAmazon/rascunho-${CONTA}`, {
      contaAmazonOuterRef: CANONICA,
      sku: null,
    });

    const plano = await planejar(['VIVO']);

    expect(plano.decididos.map((d) => [d.vinculo.sku, d.vinculo.daRaiz, d.decisao])).toEqual([
      ['A', false, D.apagar],
      ['B', false, D.apagar],
      ['PAI', true, D.apagar],
    ]);
    // The control first, without the family's own SKUs; then the family.
    expect(pedidos).toEqual([['VIVO'], ['A', 'B', 'PAI']]);
    expect(plano.controle).toEqual({ perguntados: 1, listados: 1 });
    expect(db.escritas).toEqual([]);
  });

  it('★ no control listing found ⇒ the run stops, the family never judged', async () => {
    familiaMorta();
    await expect(planejar([])).rejects.toThrow(ControleSemListingError);
    expect(pedidos).toEqual([['VIVO']]);
  });

  it('a conta with nothing but the family has no control ⇒ stops', async () => {
    produto('raiz');
    vinculo('raiz', 'PAI');
    await expect(planejar(['PAI'])).rejects.toThrow(ControleSemListingError);
  });

  it('the control asks for at most one search of SKUs', async () => {
    familiaMorta();
    for (let i = 0; i < SKUS_DE_CONTROLE_AMAZON + 5; i += 1) {
      vinculo(`x${String(i)}`, `X-${String(i)}`);
    }
    await planejar(Array.from({ length: 30 }, (_, i) => `X-${String(i)}`));
    expect(pedidos[0]).toHaveLength(SKUS_DE_CONTROLE_AMAZON);
  });

  it.each([
    ['sem-vinculo', 'NAO-EXISTE'],
    ['nao-e-raiz', 'A'],
    ['ambigua', 'DUPLO'],
  ])('a --familia that names no single root ⇒ %s, Amazon never asked', async (motivo, sku) => {
    familiaMorta();
    vinculo('d1', 'DUPLO');
    vinculo('d2', 'DUPLO');
    const err = await planejar(['VIVO'], [sku]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FamiliaAmazonInvalidaError);
    expect(err).toMatchObject({ motivo, sku });
    expect(pedidos).toEqual([]);
  });
});

describe('apagarVinculosSemListingAmazon', () => {
  it('★ copies each doc whole before deleting it under its stamp; the rest is untouched', async () => {
    const { a, b, pai } = familiaMorta();
    const antes = db.ler(a);
    await apagar(await planejar(['VIVO']));

    expect(diario).toEqual([
      'copia A',
      'apagado A',
      'copia B',
      'apagado B',
      'copia PAI',
      'apagado PAI',
    ]);
    expect(copias[0]).toEqual(antes);
    expect(db.escritas.map((e) => [e.verbo, e.caminho, e.comPrecondicao])).toEqual([
      ['delete', a, true],
      ['delete', b, true],
      ['delete', pai, true],
    ]);
    expect(db.ler('produtos/vivo/prodAmazon/l-vivo')).toBeDefined();
    expect(db.ler('produtos/fa')).toBeDefined();
  });

  it('★ a copy that cannot be recorded deletes nothing', async () => {
    familiaMorta();
    const plano = await planejar(['VIVO']);
    const falha = new RangeError('disco cheio');
    await expect(
      apagarVinculosSemListingAmazon(asDb(db), plano, {
        aoCopiar: () => {
          throw falha;
        },
        aoDesfecho: () => undefined,
      }),
    ).rejects.toBe(falha);
    expect(db.escritas).toEqual([]);
  });

  it('★ a write between the read and the delete ⇒ conflito: theirs is kept, and so is the root', async () => {
    const { a, pai } = familiaMorta();
    const plano = await planejar(['VIVO']);
    db.antesDaProximaEscrita(a, () => {
      vinculo('fa', 'A', { envioEstoqueAmazon: { emMs: 1 } });
    });
    await apagar(plano);
    expect(diario).toEqual([
      'copia A',
      `${F.conflito} A`,
      'copia B',
      'apagado B',
      `${F.familiaIncompleta} PAI`,
    ]);
    expect(db.ler(a)).toMatchObject({ envioEstoqueAmazon: { emMs: 1 } });
    expect(db.ler(pai)).toBeDefined();
  });

  it.each([
    ['used by the ERP since the plan', { publicacao: { estado: 'x' } }],
    ['moved to another conta', { contaAmazonOuterRef: 'documents/integracao/outra' }],
    ['pointing at another SKU', { sku: 'A2' }],
  ])('a doc %s ⇒ mudou, nothing copied or deleted', async (_caso, extra) => {
    const { a } = familiaMorta();
    const plano = await planejar(['VIVO']);
    vinculo('fa', 'A', extra);
    await apagar(plano);
    expect(diario[0]).toBe(`${F.mudou} A`);
    expect(diario.at(-1)).toBe(`${F.familiaIncompleta} PAI`);
    expect(db.ler(a)).toBeDefined();
  });

  it('a child already gone counts as gone: the root still goes', async () => {
    const { a, pai } = familiaMorta();
    const plano = await planejar(['VIVO']);
    db.apagar(a);
    await apagar(plano);
    expect(diario).toEqual([`${F.sumido} A`, 'copia B', 'apagado B', 'copia PAI', 'apagado PAI']);
    expect(db.ler(pai)).toBeUndefined();
  });

  it('a kept child is never deleted', async () => {
    const { a } = familiaMorta();
    await apagar(await planejar(['VIVO', 'A']));
    expect(diario).toEqual(['copia B', 'apagado B']);
    expect(db.ler(a)).toBeDefined();
  });

  it('an unknown Firestore failure propagates after the earlier outcomes', async () => {
    const { b } = familiaMorta();
    const plano = await planejar(['VIVO']);
    const falha = grpc(14, 'UNAVAILABLE');
    db.falharEscrita(b, falha);
    await expect(apagar(plano)).rejects.toBe(falha);
    expect(diario).toEqual(['copia A', 'apagado A', 'copia B']);
  });
});
