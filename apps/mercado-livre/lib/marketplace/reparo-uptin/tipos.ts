/**
 * Plain-data shapes of the UPtin repair (#2094). Nothing here reads anything:
 * the evidence is assembled by `evidenciaLocal.ts` / `evidenciaProvedor.ts` and
 * judged by the pure `planejar.ts`.
 */
import type { MlItem, MlMigrationLiveListing } from '@delfrance/integrations-mercado-livre';

export type Raw = Record<string, unknown>;

/** One document as the evidence carries it — its full path and stored data. */
export interface DocLido {
  path: string;
  data: Raw;
}

/** One unit of the repair: a conta and one closed legacy SOURCE listing it still links. */
export interface UnidadeUptin {
  integracaoId: string;
  /** ML seller id of the conta (`integracao.user_id`); null when unknown. */
  sellerUserId: number | null;
  /** The closed legacy item (`MLB…`) — the UPtin source. */
  itemId: string;
  /** Path of the source parent link (`produtos/{T}/produtoMercadoLivre/{doc}`). */
  fontePath: string;
}

export interface ProdutoLido {
  existe: boolean;
  paiId: string | null;
  /**
   * How many entries of the inert legacy Flutter fields (`marketplaceIds`,
   * `marketplace[].externalId`, `statusProdutosMarketplace` keys) name the
   * source item or one of its old variations. REPORTED, never written —
   * nothing in this app reads those fields (decision 3 of #2094).
   */
  idsLegados: number;
}

/** The `migracoesUptinMercadoLivre` receipt of this (conta, source), when one exists. */
export interface ReciboLido {
  completed: boolean;
  attempt: string;
  claimedAt: number;
}

/**
 * Everything local the planner reads about one unit. Assembled by ONE function
 * over a reader that is either the database (census, dry-run) or the
 * transaction (apply), so the two cannot drift.
 */
export interface EvidenciaLocal {
  /** The source parent link, or null when it no longer exists. */
  fonte: DocLido | null;
  /** Every OTHER parent link of this conta whose `id` is the source item. */
  outrasFontes: string[];
  /** Every variation link pointing at the source parent link (either ref form). */
  variacoesDeOrigem: DocLido[];
  /** Variation links carrying each destination item id as `itemId` (any conta). */
  membrosPorItem: Map<string, DocLido[]>;
  /** Parent links of THIS conta whose `id` is each destination family id. */
  familiasPorId: Map<string, DocLido[]>;
  /** Every variation link of each produto involved, keyed by produto id. */
  variacoesPorProduto: Map<string, DocLido[]>;
  /** Every parent link under the source produto. */
  linksDoProdutoFonte: DocLido[];
  /** The source produto and every child involved. */
  produtos: Map<string, ProdutoLido>;
  recibo: ReciboLido | null;
}

/**
 * What Mercado Livre said about the unit — fetched BEFORE any transaction and
 * never inside one (no network inside the window: rule 7 class B).
 */
export type EvidenciaProvedor =
  | {
      ok: true;
      fonte: MlItem;
      /** `null` when ML answered 404 for the migration report. */
      relatorio: MlMigrationLiveListing | null;
      /** Each reported destination ML returned readable (`code 200`, parsed). */
      destinos: Map<string, MlItem>;
      /** Moderations read for each destination, as the takeover stores them. */
      moderacoes: Map<string, unknown>;
    }
  | { ok: false; detalhe: string };

export type ResultadoPlano =
  | 'reparar'
  | 'inalterado'
  | 'ambiguo'
  | 'nao-resolvido'
  | 'excede-lote'
  | 'encerrado-sem-uptin';

export type ColecaoCriada = 'familia' | 'membro' | 'recibo';

export type OpReparo =
  | { op: 'criar'; colecao: ColecaoCriada; path: string; data: Raw }
  | { op: 'atualizar'; path: string; campos: Raw }
  | { op: 'excluir'; path: string };

export interface MembroPlanejado {
  /** The legacy numeric variation id ML migrated. */
  variacao: string;
  /** The destination item. */
  itemId: string;
  familyId: string;
  /** The child produto the member is (or will be) linked to. */
  produtoId: string;
  cobertura: 'membro-existente' | 'criar';
}

export interface FamiliaPlanejada {
  produtoId: string;
  linkDocId: string;
  familyId: string;
}

export interface PlanoReparo {
  resultado: ResultadoPlano;
  /** Machine-readable reason; `'reparar'` for a plan that writes. */
  motivo: string;
  detalhe?: Raw;
  /** Ordered writes — empty unless `resultado === 'reparar'`. */
  ops: OpReparo[];
  /** Identity signature of `ops` (see `assinaturaDoPlano`); null when nothing is written. */
  assinatura: string | null;
  /** The source produto — the anchor whose stock is resent after a repair. */
  ancora: string | null;
  /** The family links the resend re-verifies before sending. */
  familias: FamiliaPlanejada[];
  membros: MembroPlanejado[];
}
