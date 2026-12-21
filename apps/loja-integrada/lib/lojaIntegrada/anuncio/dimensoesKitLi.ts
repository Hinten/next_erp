/**
 * A kit's weight and box for an Enviar (#2358): computed from its components at the task that sends
 * them, never read from the kit. The reads are the shared Admin loader's (`CarregadorDimensoes`:
 * masked `getAll` waves, a component shared by several kits read once), the arithmetic
 * `dimensoesEfetivas`'s. One loader per call, dropped with it: like every read of this module, never
 * cached, because a component's pre-edit weight would be sent.
 *
 * Without `exigirCaixa`: a box the components cannot give reads `null`, and the computed weight still
 * goes. The pre-flight turns that into a refusal naming the components (`produtosAMedirLi`).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { produtoCollection } from '@delfrance/data/admin/collections';
import {
  CarregadorDimensoes,
  MAX_PRODUTOS_POR_LEITURA_DIMENSOES,
} from '@delfrance/data/admin/produtos';
import {
  type DimensoesDoKitLi,
  type DimensoesEfetivas,
  ehKitLi,
  produtosAMedirLi,
  rotuloDoProdutoErpLi,
} from '@delfrance/schemas';

type DadosLi = Readonly<Record<string, unknown>>;

/** A produto already read, raw. */
export interface ProdutoLidoLi {
  readonly id: string;
  readonly dados: DadosLi;
}

/**
 * The computed weight and box of each KIT among `produtos`, by id, in one loader (one wave per
 * nesting level, whatever the number of kits). No kit among them: no read at all.
 */
export async function calcularDimensoesDosKitsLi(
  db: Firestore,
  produtos: readonly ProdutoLidoLi[],
): Promise<Map<string, DimensoesEfetivas>> {
  const kits = produtos.filter((p) => ehKitLi(p.dados));
  const out = new Map<string, DimensoesEfetivas>();
  if (kits.length === 0) return out;
  // Seeded with the kits this task already read: wave 1 reads only their
  // components, parents and sub-kits — never a second billed copy of a kit.
  const carregador = new CarregadorDimensoes(db).conhecer(
    produtos.map((p) => ({ id: p.id, data: p.dados })),
  );
  await carregador.carregar(kits.map((k) => k.id));
  for (const k of kits) out.set(k.id, carregador.dimensoes(k.id));
  return out;
}

/** The fields a refusal names a produto by. */
const CAMPOS_DO_ROTULO = ['sku', 'nome'];

/**
 * What the pre-flight takes for each kit member: its computed values and, for the produtos a refusal
 * would name, how a sentence names them. Those are read only when a kit lacks a measure, in masked
 * `getAll` batches; one that is gone is named by its id.
 */
export async function lerDimensoesDosKitsLi(
  db: Firestore,
  produtos: readonly ProdutoLidoLi[],
): Promise<Map<string, DimensoesDoKitLi>> {
  const calculadas = await calcularDimensoesDosKitsLi(db, produtos);
  const aMedir = new Map<string, readonly string[]>();
  for (const p of produtos) {
    const efetivas = calculadas.get(p.id);
    if (efetivas !== undefined) aMedir.set(p.id, produtosAMedirLi(p.dados, efetivas));
  }
  const rotulos = await lerRotulosLi(db, [...new Set([...aMedir.values()].flat())]);
  const out = new Map<string, DimensoesDoKitLi>();
  for (const [id, efetivas] of calculadas) {
    const proprios: Record<string, string> = {};
    for (const i of aMedir.get(id) ?? []) {
      const rotulo = rotulos.get(i);
      if (rotulo !== undefined) proprios[i] = rotulo;
    }
    out.set(id, { efetivas, rotulos: proprios });
  }
  return out;
}

async function lerRotulosLi(db: Firestore, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < ids.length; i += MAX_PRODUTOS_POR_LEITURA_DIMENSOES) {
    const fatia = ids.slice(i, i + MAX_PRODUTOS_POR_LEITURA_DIMENSOES);
    const snaps = await db.getAll(...fatia.map((id) => produtoCollection.docRef(db, {}, id)), {
      fieldMask: CAMPOS_DO_ROTULO,
    });
    fatia.forEach((id, n) => {
      const snap = snaps[n];
      if (snap?.exists !== true) return;
      out.set(id, rotuloDoProdutoErpLi({ id, dados: (snap.data() ?? {}) as DadosLi }));
    });
  }
  return out;
}
