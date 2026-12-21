/**
 * The IO half of `dimensoesPublicacao.ts`: the effective weight/box lookup for
 * the produtos one publish (or one fiscal re-send) touches (#2358).
 *
 * ⚠️ Reads NOTHING when no produto in hand is a kit with components: a non-kit's
 * effective values are its own stored ones (`dimensoesEfetivas` → `proprio`,
 * no parent fallback), which the caller has already read. Only a kit pays for
 * its components — one `CarregadorDimensoes` (masked, batched `getAll`, memo
 * for this call only — never `@delfrance/data/admin/cache`, which would serve a
 * warm instance a component's PRE-EDIT weight).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { CarregadorDimensoes } from '@delfrance/data/admin/produtos';
import {
  dimensoesEfetivas,
  produtoParaDimensoesArmazenado,
  temComposicaoDeKit,
  type DimensoesEfetivas,
  type DimensoesEfetivasOptions,
  type ProdutoParaDimensoes,
} from '@delfrance/schemas';

export type DimensoesDe = (id: string, opts?: DimensoesEfetivasOptions) => DimensoesEfetivas;

export async function carregarDimensoesDoAnuncio(
  db: Firestore,
  produtos: ReadonlyArray<{ readonly id: string; readonly data: unknown }>,
): Promise<DimensoesDe> {
  // Prototype-less: the reader asks `id in mapa`.
  const local = Object.create(null) as Record<string, ProdutoParaDimensoes>;
  for (const p of produtos) local[p.id] = produtoParaDimensoesArmazenado(p.data);
  if (!Object.values(local).some((p) => temComposicaoDeKit(p))) {
    return (id, opts) => dimensoesEfetivas(id, local, opts);
  }
  // Seeded with the documents in hand: wave 1 reads only components, parents
  // and sub-kits, never a second billed copy of a produto this call holds.
  const carregador = new CarregadorDimensoes(db).conhecer(produtos);
  await carregador.carregar(produtos.map((p) => p.id));
  return (id, opts) => carregador.dimensoes(id, opts);
}
