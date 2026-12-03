/**
 * The UPtin repair's DECISION (#2094) — pure: evidence in, plan out.
 *
 * One unit is one closed legacy SOURCE listing a conta still links. The legacy
 * Flutter takeover left three shapes behind (see `README.md`): the source's
 * parent link and old variation links surviving next to the replacements
 * ("zombie ids"), replacements never linked at all, and families bound through
 * a global fallback to another produto. This planner decides, for one unit,
 * whether the repair may write — and if so exactly what — using the same rules
 * the live takeover uses (`importacao/uptinVinculos.ts`).
 *
 * Its bias is the issue's: a speculative write is worse than a manual review.
 * Any missing, conflicting or uncertain evidence ends the unit as `ambiguo`
 * (a human decides) or `nao-resolvido` (not ready, try again later), with no
 * partial write. A unit that repairs is ALL-OR-NOTHING.
 */
import { refMatchesIntegracao, toDocPathOrNull, toOuterRef } from '@delfrance/schemas';
import {
  idLocalMercadoLivre,
  UPTIN_PENDING_TAG,
  UPTIN_SOURCE_TAG,
  type MlItem,
} from '@delfrance/integrations-mercado-livre';
import {
  migracaoUptinMercadoLivreCollection,
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import { sha256Hex } from '@delfrance/data/admin';
import { contaRefForms } from '@delfrance/data/admin/produtos';

import {
  destinoUptinConfirmado,
  familiaDoMembro,
  idDocFamiliaUptin,
  indexarVariacoesDeOrigem,
  montarReciboUptinConcluido,
  montarVinculoFamiliaUptin,
  montarVinculoMembroUptin,
  ownedLegacy,
  parseUptinReplacements,
  variationId,
  vendedorConfere,
} from '../importacao/uptinVinculos';
import type {
  DocLido,
  EvidenciaLocal,
  EvidenciaProvedor,
  FamiliaPlanejada,
  MembroPlanejado,
  OpReparo,
  PlanoReparo,
  Raw,
  ResultadoPlano,
  UnidadeUptin,
} from './tipos';

/** Firestore's per-commit write cap. A unit above it is never split. */
export const MAX_OPS_POR_UNIDADE = 500;

/** `produtos/{id}/…` → `{id}`. */
export function produtoDoPath(path: string): string {
  return path.split('/')[1] ?? '';
}

/** `…/{col}/{doc}` → `{doc}`. */
export function docIdDoPath(path: string): string {
  return path.split('/').at(-1) ?? '';
}

/** The bare path a stored ref (either form) names, or null. */
function caminho(ref: unknown): string | null {
  return toDocPathOrNull(ref);
}

/** The receipt doc of a (conta, source) — the same id the live takeover uses. */
export function caminhoDoRecibo(integracaoId: string, itemId: string): string {
  return migracaoUptinMercadoLivreCollection.docPath({}, sha256Hex(`${integracaoId}|${itemId}`));
}

/**
 * The IDENTITY of a plan: which documents it creates (and as what), updates
 * (which fields) and deletes. The apply phase re-plans inside its transaction
 * and writes only when this matches the plan the operator reviewed.
 *
 * ⚠️ Deliberately blind to every value the live system moves on its own —
 * `ultimaModificacao`, `estado`, `status`, moderations: stock sends and the
 * `items` webhook rewrite those constantly, so including them would report
 * every unit as changed. What it does see is what a concurrent ERP write would
 * change: a link deleted by an operator, a member linked by publish, a family
 * bound elsewhere — each changes the op list, and the unit is not written.
 */
export function assinaturaDoPlano(ops: readonly OpReparo[]): string {
  const linhas = ops.map((op) => {
    if (op.op === 'excluir') return `excluir|${op.path}`;
    if (op.op === 'atualizar') {
      return `atualizar|${op.path}|${Object.keys(op.campos).sort().join(',')}`;
    }
    const d = op.data;
    return [
      'criar',
      op.colecao,
      op.path,
      String(d.itemId ?? ''),
      String(d.id ?? ''),
      caminho(d.produtoMercadoLivreOuterRef) ?? '',
      caminho(d.produtoVariacaoOuterRef) ?? '',
      String(d.produtoId ?? ''),
      String(d.linkDocId ?? ''),
    ].join('|');
  });
  return sha256Hex(linhas.sort().join('\n'));
}

function semEscrita(resultado: ResultadoPlano, motivo: string, detalhe?: Raw): PlanoReparo {
  return {
    resultado,
    motivo,
    ...(detalhe ? { detalhe } : {}),
    ops: [],
    assinatura: null,
    ancora: null,
    familias: [],
    membros: [],
  };
}

export interface EntradaDoPlano {
  unidade: UnidadeUptin;
  local: EvidenciaLocal;
  provedor: EvidenciaProvedor;
  /** Another active conta carries the same ML seller id. */
  contaCompartilhaVendedor: boolean;
  now: number;
}

/** Decide one unit. Pure. */
export function planejarReparoUptin(entrada: EntradaDoPlano): PlanoReparo {
  const { unidade, local, provedor, now } = entrada;
  const conta = unidade.integracaoId;
  const itemId = unidade.itemId;

  /* --------------------------- the source itself --------------------------- */
  const fonte = local.fonte;
  if (!fonte) return semEscrita('inalterado', 'fonte-ausente');
  if (!ownedLegacy(fonte.data, conta, itemId)) return semEscrita('inalterado', 'fonte-mudou');
  if (entrada.contaCompartilhaVendedor) {
    return semEscrita('nao-resolvido', 'conta-compartilha-vendedor');
  }
  if (local.recibo) {
    // The live takeover owns an open claim; a completed one with the source
    // still present means someone re-created the link — neither is ours.
    return local.recibo.completed
      ? semEscrita('ambiguo', 'recibo-concluido-com-origem')
      : semEscrita('nao-resolvido', 'migracao-do-app-em-andamento');
  }

  /* ----------------------------- ML's evidence ----------------------------- */
  if (!provedor.ok) {
    return semEscrita('nao-resolvido', 'leitura-do-provedor', { erro: provedor.detalhe });
  }
  const item = provedor.fonte;
  if (!vendedorConfere(item, itemId, unidade.sellerUserId)) {
    return semEscrita('nao-resolvido', 'vendedor-diferente');
  }
  const tags = item.tags ?? [];
  const ehFonte = tags.includes(UPTIN_SOURCE_TAG);
  if (item.status !== 'closed') {
    return semEscrita(
      'nao-resolvido',
      ehFonte || tags.includes(UPTIN_PENDING_TAG) ? 'migracao-em-andamento' : 'fonte-nao-encerrada',
      { status: item.status ?? null },
    );
  }
  if (!ehFonte) {
    return semEscrita('encerrado-sem-uptin', 'encerrado-sem-uptin', {
      estado: fonte.data.estado ?? null,
    });
  }
  const relatorio = provedor.relatorio;
  if (!relatorio) return semEscrita('nao-resolvido', 'relatorio-ausente');
  if (relatorio.item_id != null && relatorio.item_id !== itemId) {
    return semEscrita('nao-resolvido', 'relatorio-de-outro-anuncio');
  }
  if (relatorio.activation_completed == null) {
    return semEscrita('nao-resolvido', 'ativacao-pendente');
  }
  const parsed = parseUptinReplacements(relatorio, itemId);
  if (!parsed.ok) return semEscrita('nao-resolvido', parsed.recusa.codigo);
  const destinos = new Map<string, MlItem>();
  for (const id of parsed.newIds) {
    const dest = provedor.destinos.get(id);
    if (!dest) return semEscrita('nao-resolvido', 'destino-ilegivel', { itemId: id });
    const recusa = destinoUptinConfirmado(dest, unidade.sellerUserId);
    if (recusa) return semEscrita('nao-resolvido', recusa.codigo, { itemId: id });
    destinos.set(id, dest);
  }

  /* ---------------------------- local structure ---------------------------- */
  if (local.outrasFontes.length > 0) {
    return semEscrita('ambiguo', 'origem-duplicada', { paths: local.outrasFontes });
  }
  const ancora = produtoDoPath(fonte.path);
  const produtoFonte = local.produtos.get(ancora);
  if (!produtoFonte?.existe) {
    return semEscrita('nao-resolvido', 'produto-ausente', { produtoId: ancora });
  }
  if (produtoFonte.paiId) {
    return semEscrita('ambiguo', 'fonte-em-variacao', {
      produtoId: ancora,
      paiId: produtoFonte.paiId,
    });
  }
  const filhoDaAncora = (produtoId: string): boolean => {
    const p = local.produtos.get(produtoId);
    return p?.existe === true && p.paiId === ancora;
  };

  // Every link pointing at the source must be a legacy variation of THIS conta.
  for (const link of local.variacoesDeOrigem) {
    if (link.data.itemId) {
      return semEscrita('ambiguo', 'membro-aponta-para-origem', { path: link.path });
    }
    if (link.data.contaOuterRef != null && !refMatchesIntegracao(link.data.contaOuterRef, conta)) {
      return semEscrita('ambiguo', 'variacao-de-outra-conta', { path: link.path });
    }
  }
  const porVariacao = indexarVariacoesDeOrigem(
    local.variacoesDeOrigem.map((link) => ({
      docId: docIdDoPath(link.path),
      produtoId: produtoDoPath(link.path),
      data: link.data,
    })),
    conta,
  );
  for (const [variacao, candidatos] of porVariacao) {
    if (candidatos.some((c) => c.produtoId === ancora)) {
      return semEscrita('ambiguo', 'variacao-na-raiz', { variacao });
    }
  }

  // An old variation ML did NOT migrate. If the closed source still lists it,
  // ML kept it out of the migration on purpose — a human decides. If the
  // source's live list omits it, it was already gone before the migration (a
  // #707 phantom) and is as dead as the source. Without that list there is no
  // way to tell the two apart.
  const variacoesDaFonte = new Set(
    (item.variations ?? []).map((v) => variationId(v.id)).filter((v): v is string => v != null),
  );
  for (const [variacao] of porVariacao) {
    if (parsed.replacements.has(variacao)) continue;
    if (variacoesDaFonte.size === 0) {
      return semEscrita('ambiguo', 'variacoes-da-origem-desconhecidas', { variacao });
    }
    if (variacoesDaFonte.has(variacao)) {
      return semEscrita('ambiguo', 'variacao-nao-migrada', { variacao });
    }
  }

  /* --------------------------- member by member ---------------------------- */
  const membros: MembroPlanejado[] = [];
  const origemDoMembro = new Map<string, DocLido>();
  const existenteDoMembro = new Map<string, DocLido>();
  const filhosUsados = new Set<string>();
  for (const [variacao, novoId] of parsed.replacements) {
    const dest = destinos.get(novoId)!;
    const familyId = familiaDoMembro(dest);
    const candidatos = porVariacao.get(variacao) ?? [];
    if (candidatos.length > 1) {
      return semEscrita('ambiguo', 'variacao-com-varios-vinculos', { variacao });
    }
    const antiga = candidatos[0];
    const existentes = local.membrosPorItem.get(novoId) ?? [];
    if (existentes.length > 1) {
      return semEscrita('ambiguo', 'membro-duplicado', {
        itemId: novoId,
        paths: existentes.map((l) => l.path),
      });
    }
    const existente = existentes[0];
    let filho: string;
    let cobertura: MembroPlanejado['cobertura'];
    if (existente) {
      filho = produtoDoPath(existente.path);
      if (antiga && antiga.produtoId !== filho) {
        return semEscrita('ambiguo', 'membro-em-outro-filho', {
          itemId: novoId,
          membro: existente.path,
          produtoDaVariacao: antiga.produtoId,
        });
      }
      if (
        existente.data.contaOuterRef != null &&
        !refMatchesIntegracao(existente.data.contaOuterRef, conta)
      ) {
        return semEscrita('ambiguo', 'membro-de-outra-conta', { path: existente.path });
      }
      cobertura = 'membro-existente';
      existenteDoMembro.set(novoId, existente);
    } else {
      // Decision 4 of #2094: without the old link there is no PROOF of which
      // ERP child this variation was — no SKU or title matching.
      if (!antiga) {
        return semEscrita('ambiguo', 'variacao-sem-vinculo', { variacao, itemId: novoId });
      }
      filho = antiga.produtoId;
      cobertura = 'criar';
      const link = local.variacoesDeOrigem.find(
        (l) =>
          produtoDoPath(l.path) === antiga.produtoId && docIdDoPath(l.path) === antiga.linkDocId,
      )!;
      origemDoMembro.set(novoId, link);
    }
    if (!filhoDaAncora(filho)) {
      return semEscrita('ambiguo', 'filho-fora-da-familia', { itemId: novoId, produtoId: filho });
    }
    if (filhosUsados.has(filho)) {
      return semEscrita('ambiguo', 'variacoes-no-mesmo-produto', { produtoId: filho });
    }
    filhosUsados.add(filho);
    membros.push({ variacao, itemId: novoId, familyId, produtoId: filho, cobertura });
  }

  /* ---------------------------- family by family --------------------------- */
  const porFamilia = new Map<string, MembroPlanejado[]>();
  for (const m of membros) {
    const lista = porFamilia.get(m.familyId) ?? [];
    lista.push(m);
    porFamilia.set(m.familyId, lista);
  }
  const dividida = porFamilia.size > 1;
  const ops: OpReparo[] = [];
  const familias: FamiliaPlanejada[] = [];
  for (const [familyId, lista] of porFamilia) {
    const links = local.familiasPorId.get(familyId) ?? [];
    if (links.length > 1) {
      return semEscrita('ambiguo', 'familia-duplicada', {
        familyId,
        paths: links.map((l) => l.path),
      });
    }
    let familyDocId: string;
    let familyPath: string;
    const existente = links[0];
    if (existente) {
      const dono = produtoDoPath(existente.path);
      if (dono !== ancora) {
        // The global-fallback shape. Re-homing it would move links off a
        // produto that may carry pedidos, reservations and stock of its own —
        // a human decides; the census prints what the move would be.
        return semEscrita('ambiguo', 'familia-em-outro-produto', {
          familyId,
          de: existente.path,
          para: produtoMercadoLivreLinkCollection.docPath(
            { produtoId: ancora },
            idDocFamiliaUptin(familyId),
          ),
          membros: lista.map((m) => existenteDoMembro.get(m.itemId)?.path ?? null),
        });
      }
      if (existente.data.isUserProductModel !== true) {
        return semEscrita('ambiguo', 'familia-nao-up', { path: existente.path });
      }
      familyDocId = docIdDoPath(existente.path);
      familyPath = existente.path;
      // Only identity fields on an EXISTING family link — never provider data
      // read outside the transaction, which would overwrite a newer webhook fold.
      const campos: Raw = {};
      if (dividida && existente.data.uptinSomenteMembros !== true) {
        campos.uptinSomenteMembros = true;
      }
      // A third stored form of the conta ref still matches the conta, but the
      // link trigger's survivor check reads only the two canonical forms: left
      // alone, deleting the source would drop the conta from the produto.
      const ref = existente.data.contaOuterRef;
      if (typeof ref !== 'string' || !contaRefForms(conta).includes(ref)) {
        campos.contaOuterRef = toOuterRef(`integracao/${conta}`);
      }
      if (Object.keys(campos).length > 0) ops.push({ op: 'atualizar', path: familyPath, campos });
    } else {
      familyDocId = idDocFamiliaUptin(familyId);
      familyPath = produtoMercadoLivreLinkCollection.docPath({ produtoId: ancora }, familyDocId);
      if (local.linksDoProdutoFonte.some((l) => l.path === familyPath)) {
        return semEscrita('ambiguo', 'conflito-familia', { familyId, path: familyPath });
      }
    }

    // Every covered member must already belong to THIS family link, and no
    // child may hold a different member of it.
    for (const m of lista) {
      const existenteM = existenteDoMembro.get(m.itemId);
      if (existenteM && caminho(existenteM.data.produtoMercadoLivreOuterRef) !== familyPath) {
        return semEscrita('ambiguo', 'membro-em-outra-familia', {
          itemId: m.itemId,
          path: existenteM.path,
          familia: familyPath,
        });
      }
      const outros = (local.variacoesPorProduto.get(m.produtoId) ?? []).filter(
        (l) =>
          caminho(l.data.produtoMercadoLivreOuterRef) === familyPath && l.data.itemId !== m.itemId,
      );
      if (outros.length > 0) {
        return semEscrita('ambiguo', 'filho-com-outro-membro', {
          produtoId: m.produtoId,
          paths: outros.map((l) => l.path),
        });
      }
    }

    const criados: Array<{ path: string; data: Raw }> = [];
    for (const m of lista) {
      if (m.cobertura !== 'criar') continue;
      const path = variacaoMercadoLivreLinkCollection.docPath(
        { produtoId: m.produtoId },
        idLocalMercadoLivre(familyDocId, m.itemId),
      );
      if ((local.variacoesPorProduto.get(m.produtoId) ?? []).some((l) => l.path === path)) {
        return semEscrita('ambiguo', 'conflito-membro', { itemId: m.itemId, path });
      }
      criados.push({
        path,
        data: montarVinculoMembroUptin({
          old: origemDoMembro.get(m.itemId)!.data,
          existente: undefined,
          member: destinos.get(m.itemId)!,
          integracaoId: conta,
          parentPath: familyPath,
          produtoId: m.produtoId,
          moderacoes: provedor.moderacoes.get(m.itemId),
        }),
      });
    }

    if (!existente) {
      const familia = montarVinculoFamiliaUptin({
        raw: fonte.data,
        existente: undefined,
        integracaoId: conta,
        familyId,
        familyName: destinos.get(lista[0]!.itemId)!.family_name,
        facts: [
          ...lista
            .map((m) => existenteDoMembro.get(m.itemId)?.data)
            .filter((d): d is Raw => d != null),
          ...criados.map((c) => c.data),
        ],
        dividida,
        now,
      });
      if (!familia.ok) return semEscrita('nao-resolvido', familia.recusa.codigo, { familyId });
      ops.push({ op: 'criar', colecao: 'familia', path: familyPath, data: familia.data });
    }
    for (const c of criados) ops.push({ op: 'criar', colecao: 'membro', ...c });
    familias.push({ produtoId: ancora, linkDocId: familyDocId, familyId });
  }

  /* ------------------------------- the prune ------------------------------- */
  for (const link of local.variacoesDeOrigem) ops.push({ op: 'excluir', path: link.path });
  ops.push({ op: 'excluir', path: fonte.path });
  ops.push({
    op: 'criar',
    colecao: 'recibo',
    path: caminhoDoRecibo(conta, itemId),
    data: montarReciboUptinConcluido({
      produtoId: ancora,
      linkDocId: docIdDoPath(fonte.path),
      sellerUserId: unidade.sellerUserId,
      claim: null,
      now,
    }),
  });

  if (ops.length > MAX_OPS_POR_UNIDADE) {
    return semEscrita('excede-lote', 'excede-lote', { ops: ops.length });
  }
  return {
    resultado: 'reparar',
    motivo: 'reparar',
    ops,
    assinatura: assinaturaDoPlano(ops),
    ancora,
    familias,
    membros,
  };
}
