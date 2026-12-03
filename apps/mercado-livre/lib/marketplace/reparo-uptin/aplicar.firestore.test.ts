/**
 * The UPtin repair (#2094) on a REAL Firestore (the emulator lane): the Admin
 * SDK transaction with collection-group `in` queries and subcollection reads
 * inside it, `create` on the documents it plans, and the real tier-1
 * `adicionarContaSeViva` heal afterwards — none of which the offline suite's
 * in-memory fake can prove.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  integracaoCollection,
  produtoCollection,
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  idLocalMercadoLivre,
  UPTIN_DESTINATION_TAG,
  UPTIN_SOURCE_TAG,
  type MlItem,
} from '@delfrance/integrations-mercado-livre';
import { toOuterRef } from '@delfrance/schemas';

import { getAdminFirestore } from '@/lib/firebase/admin';
import { idDocFamiliaUptin } from '../importacao/uptinVinculos';
import { executarReparo } from './aplicar';
import { refDoCaminho } from './caminhos';
import { executarCenso, unidadesReparaveis } from './censo';
import type { Evidencia } from './jsonl';
import { caminhoDoRecibo } from './planejar';
import { registroDePreImagens } from './preImagem';
import type { EvidenciaProvedor } from './tipos';

class EvidenciaMemoria implements Evidencia {
  readonly caminho = 'memoria';
  readonly linhas: Record<string, unknown>[] = [];
  escrever(linha: Record<string, unknown>): void {
    this.linhas.push(structuredClone(linha));
  }
  concluir(): void {}
  abortar(): void {}
}

describe.skipIf(!process.env.FIRESTORE_EMULATOR_HOST)('UPtin repair on Firestore', () => {
  async function semear() {
    const db = getAdminFirestore();
    const s = randomUUID().replaceAll('-', '').slice(0, 12);
    const conta = `conta-${s}`;
    const contaRef = toOuterRef(`integracao/${conta}`);
    const base = `base-${s}`;
    const filhos = [`left-${s}`, `right-${s}`];
    const numero = BigInt(`0x${s}`) * 10n;
    const itemId = `MLB${String(numero)}`;
    const membros = [`MLB${String(numero + 1n)}`, `MLB${String(numero + 2n)}`];
    const familyId = String(numero + 3n);
    // One ML seller per seeded world: the census refuses contas that SHARE a
    // seller, and the emulator keeps every earlier test's conta.
    const seller = Number(numero % 1_000_000_000n) + 1;
    await integracaoCollection.docRef(db, {}, conta).set({ tipo: 1, ativo: true, user_id: seller });
    await produtoCollection.docRef(db, {}, base).set({ nome: 'Base', paiId: null });
    for (const f of filhos) await produtoCollection.docRef(db, {}, f).set({ paiId: base });
    const fonte = produtoMercadoLivreLinkCollection.docRef(db, { produtoId: base }, 'old');
    await fonte.set({ id: itemId, contaOuterRef: contaRef, estado: 'am', descricao: 'Texto' });
    const antigos = filhos.map((f) =>
      variacaoMercadoLivreLinkCollection.docRef(db, { produtoId: f }, 'old'),
    );
    await antigos[0]!.set({ id: 111, produtoMercadoLivreOuterRef: fonte.path });
    await antigos[1]!.set({ id: 222, produtoMercadoLivreOuterRef: toOuterRef(fonte.path) });

    const destino = (id: string): MlItem => ({
      id,
      seller_id: seller,
      family_id: familyId,
      family_name: 'Família',
      user_product_id: `UP-${id}`,
      status: 'active',
      tags: [UPTIN_DESTINATION_TAG],
    });
    const provedor: EvidenciaProvedor = {
      ok: true,
      fonte: {
        id: itemId,
        seller_id: seller,
        status: 'closed',
        tags: [UPTIN_SOURCE_TAG],
        variations: [{ id: 111 }, { id: 222 }],
      },
      relatorio: {
        item_id: itemId,
        activation_completed: '2026-10-01T12:00:00Z',
        new_items: [
          { variation_id: 111, new_item_id: membros[0]! },
          { variation_id: 222, new_item_id: membros[1]! },
        ],
      },
      destinos: new Map(membros.map((id) => [id, destino(id)])),
      moderacoes: new Map(),
    };
    const api = {
      getItemsByIds: vi.fn(async (ids: readonly string[]) =>
        ids.map((id) =>
          id === itemId
            ? { code: 200, body: provedor.ok ? provedor.fonte : {} }
            : { code: 404, body: {} },
        ),
      ),
    };
    const censo = async () => {
      const evidencia = new EvidenciaMemoria();
      await executarCenso({
        db,
        now: () => 1,
        evidencia,
        contas: [conta],
        catalogo: false,
        abrirConta: async () => ({ api: api as never }),
        lerProvedor: async () => provedor,
      });
      return unidadesReparaveis(evidencia.linhas);
    };
    const reparar = async (plano: Awaited<ReturnType<typeof censo>>) => {
      const evidencia = new EvidenciaMemoria();
      const resumo = await executarReparo(
        {
          db,
          now: () => 2,
          apply: true,
          evidencia,
          preImagens: registroDePreImagens(new EvidenciaMemoria()),
          abrirConta: async () => ({ api: {} as never }),
          lerProvedor: async () => provedor,
        },
        plano,
      );
      return { resumo, evidencia };
    };
    const familia = produtoMercadoLivreLinkCollection.docRef(
      db,
      { produtoId: base },
      idDocFamiliaUptin(familyId),
    );
    const novoMembro = (i: number) =>
      variacaoMercadoLivreLinkCollection.docRef(
        db,
        { produtoId: filhos[i]! },
        idLocalMercadoLivre(idDocFamiliaUptin(familyId), membros[i]!),
      );
    return {
      db,
      conta,
      itemId,
      base,
      fonte,
      antigos,
      familia,
      novoMembro,
      membros,
      censo,
      reparar,
    };
  }

  it('links the replacements, prunes the source, heals the anchor — and a second census is clean', async () => {
    const w = await semear();
    const plano = await w.censo();
    expect(plano).toHaveLength(1);
    const { resumo } = await w.reparar(plano);
    expect(resumo).toMatchObject({ reparados: 1, divergentes: 0, falhas: 0 });

    expect((await w.fonte.get()).exists).toBe(false);
    for (const ref of w.antigos) expect((await ref.get()).exists).toBe(false);
    expect((await w.familia.get()).data()).toMatchObject({
      id: expect.any(String),
      isUserProductModel: true,
      descricao: 'Texto',
    });
    expect((await w.novoMembro(1).get()).data()).toMatchObject({
      itemId: w.membros[1],
      produtoMercadoLivreOuterRef: toOuterRef(w.familia.path),
    });
    expect(
      (await refDoCaminho(w.db, caminhoDoRecibo(w.conta, w.itemId)).get()).data(),
    ).toMatchObject({
      completed: true,
    });
    // The real tier-1 heal listed the conta on the anchor from the live family link.
    expect(
      (await produtoCollection.docRef(w.db, {}, w.base).get()).data()?.integracoesComProduto,
    ).toContain(w.conta);

    expect(await w.censo()).toEqual([]);
  });

  it('an operator delete between census and apply leaves everything as the operator left it', async () => {
    const w = await semear();
    const plano = await w.censo();
    expect(plano).toHaveLength(1);
    await w.antigos[1]!.delete();
    const { resumo } = await w.reparar(plano);
    expect(resumo).toMatchObject({ reparados: 0, divergentes: 1 });
    expect((await w.fonte.get()).exists).toBe(true);
    expect((await w.antigos[0]!.get()).exists).toBe(true);
    expect((await w.familia.get()).exists).toBe(false);
  });
});
