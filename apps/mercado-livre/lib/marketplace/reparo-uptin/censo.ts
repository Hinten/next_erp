/**
 * The repair's CENSUS (#2094) — read-only, always. It writes nothing to
 * Firestore and nothing to Mercado Livre; its output is the evidence file the
 * operator reviews and the `reparar` phase applies.
 *
 * Per active ML conta:
 *  1. walk the conta's PARENT links (`produtoMercadoLivre` group, one stored ref
 *     form at a time — the `linksNaoEnumerados.ts` walk, riding the declared
 *     `produtoMercadoLivre(contaOuterRef, __name__)` index);
 *  2. multiget every legacy (`MLB…`, non-User-Products) link's item and keep
 *     the closed UPtin SOURCES as units — the zombies live here;
 *  3. plan each unit on fresh ML evidence and local evidence;
 *  4. optionally census the PROVIDER catalogue (`scan`), to find live UPtin
 *     destinations no local link names — reported `sem-origem`, never repaired
 *     here: with the source link gone there is no proof of which ERP produto
 *     they belong to.
 *
 * Sources come only from local links: whether `scan` returns closed items is
 * not documented, and the zombie IS the local link.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  integracaoCollection,
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  INTEGRACAO_TIPO,
  linkHasLiveListing,
  refMatchesIntegracao,
  toDocPathOrNull,
} from '@delfrance/schemas';
import {
  UPTIN_DESTINATION_TAG,
  UPTIN_PENDING_TAG,
  UPTIN_SOURCE_TAG,
  MercadoLivreError,
  MercadoLivreHttpError,
  type MercadoLivreApi,
} from '@delfrance/integrations-mercado-livre';

import { contaRefForms } from '../anuncios/integracoesComProduto';
import { isMercadoLivreError } from '../core/respond';
import { ManualPushGuardError } from '../estoque/estoqueManual';
import { consultaDaVarreduraSemProjecao } from '../anuncios/linksNaoEnumerados';
import { UPTIN_ITEM_ID } from '../importacao/uptinVinculos';
import { lerEvidenciaLocal, leitorDoBanco } from './evidenciaLocal';
import {
  ContaLimitadaError,
  lerEvidenciaProvedor,
  lerItens,
  type ProvedorApi,
} from './evidenciaProvedor';
import { planejarReparoUptin } from './planejar';
import { opsParaEvidencia } from './aplicar';
import type { Evidencia } from './jsonl';
import type { Raw, UnidadeUptin } from './tipos';

const PAGINA = 300;
const MAX_IN = 30;

export type CensoApi = ProvedorApi & Pick<MercadoLivreApi, 'scanSellerItems'>;

export interface DepsDoCenso {
  db: Firestore;
  now: () => number;
  evidencia: Evidencia;
  /** Open a conta for ML reads; throws when it cannot be used (paused, no token). */
  abrirConta: (integracaoId: string) => Promise<{ api: CensoApi }>;
  /** Restrict the census to these contas (and skip the completeness check). */
  contas?: readonly string[];
  /** Also census the provider catalogue (`scan`) for unlinked destinations. */
  catalogo: boolean;
  lerProvedor?: typeof lerEvidenciaProvedor;
}

export interface ResumoCenso {
  contas: number;
  linksPercorridos: number;
  unidades: number;
  porResultado: Record<string, number>;
}

interface LinkPercorrido {
  path: string;
  id: unknown;
  estado: unknown;
  isUserProductModel: unknown;
}

/** Every parent link of the conta, both stored ref forms, in key order. */
async function percorrerLinksDaConta(
  db: Firestore,
  integracaoId: string,
): Promise<LinkPercorrido[]> {
  const out: LinkPercorrido[] = [];
  for (const contaRef of contaRefForms(integracaoId)) {
    let afterLinkPath: string | null = null;
    for (;;) {
      const snap = await consultaDaVarreduraSemProjecao(db, {
        integracaoId,
        contaRef,
        afterLinkPath,
        pageLimit: PAGINA,
      })
        .select('id', 'estado', 'isUserProductModel')
        .get();
      for (const d of snap.docs) {
        const data = d.data() as Raw;
        out.push({
          path: d.ref.path,
          id: data.id,
          estado: data.estado,
          isUserProductModel: data.isUserProductModel,
        });
      }
      if (snap.docs.length < PAGINA) break;
      afterLinkPath = snap.docs.at(-1)!.ref.path;
    }
  }
  return out;
}

/** Every listing id `scan` returns for the seller — ALL pages first, because `scroll_id` expires. */
async function varrerCatalogo(api: CensoApi, sellerUserId: number): Promise<string[]> {
  const ids = new Set<string>();
  let scrollId: string | null = null;
  for (;;) {
    const page = await api.scanSellerItems(sellerUserId, scrollId);
    if (page.results.length === 0) break;
    for (const id of page.results) ids.add(id);
    if (!page.scroll_id) break;
    scrollId = page.scroll_id;
  }
  return [...ids];
}

function contar(resumo: ResumoCenso, chave: string): void {
  resumo.porResultado[chave] = (resumo.porResultado[chave] ?? 0) + 1;
}

export async function executarCenso(deps: DepsDoCenso): Promise<ResumoCenso> {
  const { db, evidencia } = deps;
  const lerProvedor = deps.lerProvedor ?? lerEvidenciaProvedor;
  const resumo: ResumoCenso = { contas: 0, linksPercorridos: 0, unidades: 0, porResultado: {} };

  // Tens of documents, once per run (the `backfillIntFrete.ts` reasoning).
  const contasSnap = await integracaoCollection
    .ref(db, {})
    .where('tipo', '==', INTEGRACAO_TIPO.mercadoLivre)
    .get();
  const ativas = contasSnap.docs.filter((d) => (d.data() as Raw).ativo !== false);
  const vendedorDe = new Map<string, number | null>();
  const contasPorVendedor = new Map<number, string[]>();
  for (const d of ativas) {
    const userId = (d.data() as Raw).user_id;
    const seller = typeof userId === 'number' ? userId : null;
    vendedorDe.set(d.id, seller);
    if (seller != null)
      contasPorVendedor.set(seller, [...(contasPorVendedor.get(seller) ?? []), d.id]);
  }
  const alvo = deps.contas ? ativas.filter((d) => deps.contas!.includes(d.id)) : ativas;
  for (const pedida of deps.contas ?? []) {
    if (!ativas.some((d) => d.id === pedida)) {
      evidencia.escrever({
        kind: 'conta-ignorada',
        integracaoId: pedida,
        motivo: 'nao-e-conta-ml-ativa',
      });
    }
  }

  for (const contaSnap of alvo) {
    const integracaoId = contaSnap.id;
    const sellerUserId = vendedorDe.get(integracaoId) ?? null;
    const compartilha =
      sellerUserId != null && (contasPorVendedor.get(sellerUserId)?.length ?? 0) > 1;
    resumo.contas += 1;
    const links = await percorrerLinksDaConta(db, integracaoId);
    resumo.linksPercorridos += links.length;

    let api: CensoApi;
    try {
      ({ api } = await deps.abrirConta(integracaoId));
    } catch (err) {
      if (!(err instanceof ManualPushGuardError || isMercadoLivreError(err))) throw err;
      evidencia.escrever({
        kind: 'conta-ignorada',
        integracaoId,
        motivo: err instanceof ManualPushGuardError ? err.code : 'conta-indisponivel',
        erro: `${err.name}: ${err.message}`,
      });
      continue;
    }

    const contaResumo: Record<string, number> = {};
    const bump = (k: string): void => {
      contaResumo[k] = (contaResumo[k] ?? 0) + 1;
    };
    try {
      // (2) the legacy links' items, 20 per multiget.
      const legados = links.filter(
        (l) =>
          l.isUserProductModel !== true && typeof l.id === 'string' && UPTIN_ITEM_ID.test(l.id),
      );
      const itens = await lerItens(
        api,
        [...new Set(legados.map((l) => l.id as string))],
        ['id', 'status', 'sub_status', 'tags', 'seller_id'],
      );
      const unidades: UnidadeUptin[] = [];
      for (const link of legados) {
        const item = itens.get(link.id as string);
        const base = {
          integracaoId,
          itemId: link.id,
          fontePath: link.path,
          estado: link.estado ?? null,
        };
        if (!item) {
          bump('fonte-ilegivel');
          evidencia.escrever({ kind: 'legado', ...base, situacao: 'fonte-ilegivel' });
          continue;
        }
        const tags = item.tags ?? [];
        if (item.status === 'closed' && tags.includes(UPTIN_SOURCE_TAG)) {
          unidades.push({ integracaoId, sellerUserId, itemId: item.id, fontePath: link.path });
        } else if (item.status === 'closed') {
          // Not a UPtin source — outside this issue's scope, but a link still
          // "live" by estado on a closed item is reported, never touched.
          if (linkHasLiveListing({ id: link.id, estado: link.estado })) {
            bump('encerrado-sem-uptin');
            evidencia.escrever({ kind: 'legado', ...base, situacao: 'encerrado-sem-uptin' });
          }
        } else if (tags.includes(UPTIN_SOURCE_TAG) || tags.includes(UPTIN_PENDING_TAG)) {
          bump('migracao-em-andamento');
          evidencia.escrever({ kind: 'legado', ...base, situacao: 'migracao-em-andamento' });
        } else {
          bump('legado-ativo');
        }
      }

      // (3) plan every unit on fresh evidence.
      for (const unidade of unidades) {
        const provedor = await lerProvedor(api, integracaoId, unidade.itemId);
        const local = await lerEvidenciaLocal(db, leitorDoBanco(db), unidade, provedor);
        const plano = planejarReparoUptin({
          unidade,
          local,
          provedor,
          contaCompartilhaVendedor: compartilha,
          now: deps.now(),
        });
        resumo.unidades += 1;
        bump(plano.resultado);
        contar(resumo, plano.resultado);
        evidencia.escrever({
          kind: 'unidade',
          integracaoId,
          sellerUserId,
          itemId: unidade.itemId,
          fontePath: unidade.fontePath,
          contaCompartilhaVendedor: compartilha,
          resultado: plano.resultado,
          motivo: plano.motivo,
          detalhe: plano.detalhe ?? null,
          assinatura: plano.assinatura,
          ancora: plano.ancora,
          familias: plano.familias,
          membros: plano.membros,
          idsLegados: [...local.produtos.values()].reduce((n, p) => n + p.idsLegados, 0),
          ops: opsParaEvidencia(plano.ops),
        });
      }

      // (4) the provider catalogue: live UPtin destinations no local link names.
      if (deps.catalogo && sellerUserId != null) {
        const ids = await varrerCatalogo(api, sellerUserId);
        const vinculadosNoPai = new Set(links.map((l) => String(l.id)));
        const catalogo = await lerItens(api, ids, ['id', 'status', 'tags', 'family_id']);
        const destinos = [...catalogo.values()].filter((i) =>
          i.tags?.includes(UPTIN_DESTINATION_TAG),
        );
        const caminhosDaConta = new Set(links.map((l) => l.path));
        const comMembro = new Set<string>();
        const semPai = destinos.filter((d) => !vinculadosNoPai.has(d.id)).map((d) => d.id);
        for (let i = 0; i < semPai.length; i += MAX_IN) {
          const snap = await variacaoMercadoLivreLinkCollection
            .groupQuery(db)
            .where('itemId', 'in', semPai.slice(i, i + MAX_IN))
            .get();
          for (const d of snap.docs) {
            const data = d.data() as Raw;
            const pai = toDocPathOrNull(data.produtoMercadoLivreOuterRef);
            const daConta =
              (data.contaOuterRef != null &&
                refMatchesIntegracao(data.contaOuterRef, integracaoId)) ||
              (pai != null && caminhosDaConta.has(pai));
            if (daConta && typeof data.itemId === 'string') comMembro.add(data.itemId);
          }
        }
        let vinculados = 0;
        for (const d of destinos) {
          if (vinculadosNoPai.has(d.id) || comMembro.has(d.id)) {
            vinculados += 1;
            continue;
          }
          bump('sem-origem');
          evidencia.escrever({
            kind: 'sem-origem',
            integracaoId,
            itemId: d.id,
            familyId: d.family_id ?? null,
            status: d.status ?? null,
          });
        }
        evidencia.escrever({
          kind: 'catalogo',
          integracaoId,
          itens: ids.length,
          ilegiveis: ids.length - catalogo.size,
          destinosUptin: destinos.length,
          destinosVinculados: vinculados,
          destinosSemVinculo: destinos.length - vinculados,
        });
      }
    } catch (err) {
      if (
        err instanceof ContaLimitadaError ||
        (err instanceof MercadoLivreHttpError && err.status === 429)
      ) {
        evidencia.escrever({ kind: 'conta-limitada', integracaoId });
        continue;
      }
      if (err instanceof MercadoLivreError) {
        // A conta-level ML failure (e.g. the scan) — reported; the next conta runs.
        evidencia.escrever({
          kind: 'conta-ignorada',
          integracaoId,
          motivo: 'falha-no-mercado-livre',
          erro:
            err instanceof MercadoLivreHttpError ? `${err.name} ${String(err.status)}` : err.name,
        });
        continue;
      }
      throw err;
    }
    evidencia.escrever({
      kind: 'conta',
      integracaoId,
      sellerUserId,
      contaCompartilhaVendedor: compartilha,
      linksPercorridos: links.length,
      ...contaResumo,
    });
  }

  // A link stored under a ref form neither walk reads is invisible to this
  // census AND to the link triggers' survivor checks — count them.
  if (!deps.contas) {
    const total = (await produtoMercadoLivreLinkCollection.groupQuery(db).count().get()).data()
      .count;
    evidencia.escrever({
      kind: 'completude',
      linksNoGrupo: total,
      linksPercorridos: resumo.linksPercorridos,
      foraDasContasAtivas: total - resumo.linksPercorridos,
    });
  }
  return resumo;
}

/** The planned units of a census file that are `reparar`, as the apply phase consumes them. */
export function unidadesReparaveis(linhas: readonly Raw[]): Array<{
  unidade: UnidadeUptin;
  assinatura: string;
  contaCompartilhaVendedor: boolean;
}> {
  const out = [];
  for (const l of linhas) {
    if (l.kind !== 'unidade' || l.resultado !== 'reparar') continue;
    if (
      typeof l.integracaoId !== 'string' ||
      typeof l.itemId !== 'string' ||
      typeof l.fontePath !== 'string' ||
      typeof l.assinatura !== 'string'
    ) {
      throw new SyntaxError('Linha de unidade do censo incompleta.');
    }
    out.push({
      unidade: {
        integracaoId: l.integracaoId,
        sellerUserId: typeof l.sellerUserId === 'number' ? l.sellerUserId : null,
        itemId: l.itemId,
        fontePath: l.fontePath,
      },
      assinatura: l.assinatura,
      contaCompartilhaVendedor: l.contaCompartilhaVendedor === true,
    });
  }
  return out;
}
