/**
 * The ERP reads a Pausar or a Reativar decides on (master plan step 11), at its start and again at
 * its job's `seq` 0: the conta as the status pre-flight takes it, the clicked produto or the parent
 * it names (ONE hop), and the root as a pre-flight member with `outroDono` read. Firestore only and
 * never cached: every read here decides a start or a run. No store call, no credential.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { produtoCollection } from '@delfrance/data/admin/collections';
import {
  type ContaDoPreflightLi,
  type MembroDoPreflightLi,
  depositoDaConta,
  paiDoProdutoErp,
  rotuloDoProdutoErpLi,
  vinculoPublicadoLi,
} from '@delfrance/schemas';

import { lerContaLojaIntegrada } from '../core/leituraDaConta';
import { vinculoDoProdutoLi } from '../pedidos/vinculoProdutoLi';
import { paiParaLerPrecoLi } from '../preco/leituraPrecoErp';
import { tabelasDaContaLi } from '../preco/tabelasLi';

type DadosDoProdutoLi = Readonly<Record<string, unknown>>;

/** The produto document, raw and whole; `null` when absent. */
export async function lerProdutoBrutoLi(
  db: Firestore,
  produtoId: string,
): Promise<DadosDoProdutoLi | null> {
  const snap = await produtoCollection.docRef(db, {}, produtoId).get();
  return snap.exists ? (snap.data() ?? {}) : null;
}

/** The root's ERP label for a sentence: one Firestore read, only on an ending that names it. */
export async function rotuloDaRaizLi(db: Firestore, raiz: string): Promise<string> {
  return rotuloDoProdutoErpLi({ id: raiz, dados: (await lerProdutoBrutoLi(db, raiz)) ?? {} });
}

/**
 * The conta as the pre-flight reads it; `null` when absent or not a Loja Integrada conta. Inactive
 * only on `ativo === false` (the write context's own rule). The tabela names are not read: no status
 * refusal names a tabela.
 */
export async function lerContaDoPreflightLi(
  db: Firestore,
  contaId: string,
): Promise<ContaDoPreflightLi | null> {
  const conta = await lerContaLojaIntegrada(db, contaId);
  if (conta === null) return null;
  const tabelas = tabelasDaContaLi(conta);
  return {
    id: contaId,
    nome: conta.nome.trim() === '' ? null : conta.nome,
    ativo: conta.ativo !== false,
    tabelaNormalId: tabelas.normal,
    tabelaNormalNome: null,
    tabelaPromocionalId: tabelas.promocional,
    tabelaPromocionalNome: null,
    temDeposito: depositoDaConta(conta) !== null,
  };
}

/** The main product a clicked produto stands for: the parent to read it names, or itself. */
export function raizDoCliqueLi(produtoId: string, dados: DadosDoProdutoLi): string {
  return paiParaLerPrecoLi({ id: produtoId, dados }) ?? produtoId;
}

/** A produto's own name, as stored; `null` when it has none or only blanks. */
export function nomeDoProdutoLi(dados: DadosDoProdutoLi | null | undefined): string | null {
  const nome = dados?.nome;
  return typeof nome === 'string' && nome.trim() !== '' ? nome : null;
}

/**
 * The clicked produto, or the parent it names. `dados: null` = no such produto. A `paiId` that is no
 * ERP document id is never read: the clicked produto comes back with its own data, which names a
 * parent, so the pre-flight refuses it as no root. A parent that names a parent is not followed.
 */
export async function lerRaizDoStatusLi(
  db: Firestore,
  produtoId: string,
): Promise<{ readonly raizId: string; readonly dados: DadosDoProdutoLi | null }> {
  const dados = await lerProdutoBrutoLi(db, produtoId);
  if (dados === null) return { raizId: produtoId, dados: null };
  const raizId = raizDoCliqueLi(produtoId, dados);
  return { raizId, dados: raizId === produtoId ? dados : await lerProdutoBrutoLi(db, raizId) };
}

/**
 * The root as the status pre-flight takes it. `outroDono`: another ERP produto whose link names the
 * same store id for this conta, asked only when this conta's link names exactly one id; its name
 * read from its own document. A root that names a parent is refused anyway: nothing more is read.
 */
export async function membroDoStatusLi(
  db: Firestore,
  contaId: string,
  raiz: { readonly id: string; readonly dados: DadosDoProdutoLi },
  links: readonly unknown[],
): Promise<MembroDoPreflightLi> {
  // A pause or a resume judges no measure: a kit's are not computed here (the Enviar's read does).
  const membro = {
    id: raiz.id,
    dados: raiz.dados,
    links,
    estoquesAmbiguos: [],
    dimensoesKit: null,
  };
  if (paiDoProdutoErp(raiz.dados, raiz.id) !== null) return { ...membro, outroDono: null };
  return { ...membro, outroDono: await outroDonoLi(db, contaId, raiz.id, links) };
}

/**
 * Another ERP produto whose link names the same store id for this conta as `produtoId`'s links do,
 * asked only when they name exactly one id; its name read from its own document.
 */
export async function outroDonoLi(
  db: Firestore,
  contaId: string,
  produtoId: string,
  links: readonly unknown[],
): Promise<MembroDoPreflightLi['outroDono']> {
  const vinculo = vinculoPublicadoLi(contaId, links);
  if (vinculo.tipo !== 'vinculado') return null;
  const donos = await vinculoDoProdutoLi(db, contaId, String(vinculo.idLi));
  const ids = donos.tipo === 'um' ? [donos.donoId] : donos.tipo === 'ambiguo' ? donos.donoIds : [];
  const outro = ids.find((id) => id !== produtoId);
  if (outro === undefined) return null;
  return { id: outro, nome: nomeDoProdutoLi(await lerProdutoBrutoLi(db, outro)) };
}
