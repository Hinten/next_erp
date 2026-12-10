/**
 * The store's own fields as a link document mirrors them (master plan steps 9 and 11).
 *
 * A stored field is read by the LINK SCHEMA's own field (its `.default()` for an absent one), never
 * a copy of its defaults here. A stored value the schema refuses (`null` where it is not nullable,
 * a text `'true'`, a number) differs from any live value, so it is written over: repaired, never
 * left beside an equal default. Exact: a list is equal only element by element, in order.
 *
 * The mirror an Enviar writes ({@link espelharVinculoLi}): the store's detail onto this conta's
 * link documents of one store id, only the fields that differ, never the ficha and never the
 * description. A live value that is absent, `null`, empty or of another shape writes nothing: the
 * mirror never erases. Each document is written tier 1 on its own fresh read; a lost precondition
 * is skipped and reported, and the next Enviar or import mirrors again. A precondition orders
 * writes, not observations: an import whose detail read is older than our GET can still write its
 * older value back, and the next import or Enviar corrects it. A `removido` that flips moves the
 * conta in the produto's `integracoesComProduto` (the anchor trigger).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import { isFailedPrecondition, isNotFound } from '@delfrance/data/admin/grpcErrors';
import type { ProdutoCompletoDetalheLi } from '@delfrance/integrations-loja-integrada';
import {
  RELACAO_VINCULO_LI,
  produtoLojaIntegradaLinkSchema,
  vinculoLiDaContaEId,
} from '@delfrance/schemas';

import { guardaOPatchLi } from '../importacao/job';

/** The link fields a mirror writes. */
type CampoEspelhoLi =
  | 'sku'
  | 'nome'
  | 'ativo'
  | 'bloqueado'
  | 'removido'
  | 'categorias'
  | 'marca'
  | 'destaque'
  | 'usado';

/** The stored `chave`, as the link schema reads it, is not `vivo` (module header). */
export function difereDoArmazenadoLi(
  armazenado: Readonly<Record<string, unknown>>,
  chave: CampoEspelhoLi,
  vivo: string | boolean | readonly string[],
): boolean {
  const bruto = Object.hasOwn(armazenado, chave) ? armazenado[chave] : undefined;
  const lido = produtoLojaIntegradaLinkSchema.shape[chave].safeParse(bruto);
  if (!lido.success) return true;
  const guardado: unknown = lido.data;
  if (typeof vivo === 'string' || typeof vivo === 'boolean') return guardado !== vivo;
  if (!Array.isArray(guardado) || guardado.length !== vivo.length) return true;
  return vivo.some((v, i) => guardado[i] !== v);
}

type VivoLi = string | boolean | readonly string[];

const textoLi = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : undefined;
const booleanoLi = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const textosLi = (v: unknown): readonly string[] | undefined =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')
    ? (v as readonly string[])
    : undefined;

/** The live values a member's link mirrors; the card's fields on the main product only. */
function vivosLi(
  d: ProdutoCompletoDetalheLi,
  pai: boolean,
): Partial<Record<CampoEspelhoLi, VivoLi | undefined>> {
  const membro = {
    sku: textoLi(d.sku),
    nome: textoLi(d.nome),
    ativo: booleanoLi(d.ativo),
    bloqueado: booleanoLi(d.bloqueado),
    removido: booleanoLi(d.removido),
  };
  if (!pai) return membro;
  return {
    ...membro,
    categorias: textosLi(d.categorias),
    marca: textoLi(d.marca),
    destaque: booleanoLi(d.destaque),
    usado: booleanoLi(d.usado),
  };
}

/**
 * Mirror the store's detail onto this conta's link documents of store id `idLi` under `produtoId`
 * (module header). `perdidos`: the documents whose precondition was lost, or which were deleted.
 */
export async function espelharVinculoLi(
  db: Firestore,
  alvo: {
    readonly contaId: string;
    readonly produtoId: string;
    readonly idLi: number;
    readonly pai: boolean;
  },
  detalhe: ProdutoCompletoDetalheLi,
): Promise<{ readonly gravados: number; readonly perdidos: readonly string[] }> {
  const vivos = Object.entries(vivosLi(detalhe, alvo.pai)) as [
    CampoEspelhoLi,
    VivoLi | undefined,
  ][];
  const snap = await produtoLojaIntegradaLinkCollection
    .ref(db, { produtoId: alvo.produtoId })
    .get();
  let gravados = 0;
  const perdidos: string[] = [];
  for (const doc of snap.docs) {
    const dados = doc.data() as Readonly<Record<string, unknown>>;
    if (vinculoLiDaContaEId(dados, alvo.contaId, alvo.idLi) !== RELACAO_VINCULO_LI.mesmo) continue;
    const patch: Record<string, unknown> = {};
    for (const [chave, vivo] of vivos) {
      if (vivo !== undefined && difereDoArmazenadoLi(dados, chave, vivo)) patch[chave] = vivo;
    }
    if (Object.keys(patch).length === 0) continue;
    try {
      await doc.ref.update(patch, { lastUpdateTime: doc.updateTime });
      gravados += 1;
    } catch (err) {
      if (isNotFound(err)) {
        perdidos.push(doc.id);
        continue;
      }
      if (!isFailedPrecondition(err)) throw err;
      // The SDK retries a write whose reply was lost with the same precondition: ours may be there.
      if (guardaOPatchLi((await doc.ref.get()).data(), patch)) gravados += 1;
      else perdidos.push(doc.id);
    }
  }
  return { gravados, perdidos };
}
