import { coerceToMillis } from '@delfrance/core/datetime';
import { z } from 'zod';
import type { CollectionMetadata } from './types';
import {
  mlModeracaoSchema,
  moderacaoAguardaCorrecao,
  moderacaoRemoveuAnuncio,
  type MlModeracao,
} from './produto/collection/mercadoLivreLink';
import {
  ESTADO_ANUNCIO_SHOPEE,
  SHOPEE_ITEM_STATUS,
  estadoAnuncioShopeeSchema,
  itemIdEnderecavelShopee,
  shopeeViolacaoSchema,
  type ShopeeViolacao,
} from './produto/collection/shopeeLink';
import { millisSinceEpoch } from './shared/datetime';
import { ttlExpiry } from './shared/ttl';

/**
 * `problemasAnuncio` — what a marketplace holds against ONE listing: stopped,
 * demoted, removed or refused. One document per listing, on the page
 * `/produtos/problemas` and in the MCP tool `listar_problemas_anuncios`. It
 * replaces the per-listing `anuncioComViolacao` alert, which filled the bell.
 *
 * The readers below are pure and total: they take a stored link body (or the
 * issues Amazon returned) and never throw, because a trigger that throws on a
 * malformed document is redelivered for ever.
 *
 * ⚠️ Every instant here is MILLISECONDS.
 */

// Mirror `PERM.produto` from @delfrance/auth: no new bits, so no claims change.
const PERM_PRODUTO_READ = 1n << 8n;
const PERM_PRODUTO_WRITE = 1n << 9n;
const PERM_PRODUTO_DELETE = 1n << 10n;

/* -------------------------------------------------------------------------- */
/*                                Vocabularies                                */
/* -------------------------------------------------------------------------- */

export const CANAL_PROBLEMA_ANUNCIO_LABELS = {
  mercadoLivre: 'Mercado Livre',
  shopee: 'Shopee',
  amazon: 'Amazon',
} as const;
export const canalProblemaAnuncioSchema = z
  .enum(['mercadoLivre', 'shopee', 'amazon'])
  .meta({ labels: CANAL_PROBLEMA_ANUNCIO_LABELS });
export type CanalProblemaAnuncio = z.infer<typeof canalProblemaAnuncioSchema>;
/** Named members of {@link canalProblemaAnuncioSchema}. */
export const CANAL_PROBLEMA_ANUNCIO = {
  mercadoLivre: 'mercadoLivre',
  shopee: 'shopee',
  amazon: 'amazon',
} as const satisfies Record<string, CanalProblemaAnuncio>;

export const EFEITO_PROBLEMA_ANUNCIO_LABELS = {
  parado: 'Parado, dá para corrigir',
  penalizado: 'Vendendo com menos exposição',
  removido: 'Removido pelo marketplace',
  erro: 'Com erro',
} as const;
/** What the problem does to sales — the page's main filter. */
export const efeitoProblemaAnuncioSchema = z
  .enum(['parado', 'penalizado', 'removido', 'erro'])
  .meta({ labels: EFEITO_PROBLEMA_ANUNCIO_LABELS });
export type EfeitoProblemaAnuncio = z.infer<typeof efeitoProblemaAnuncioSchema>;
/** Named members of {@link efeitoProblemaAnuncioSchema}. */
export const EFEITO_PROBLEMA_ANUNCIO = {
  /** Not selling, and the seller can fix it. */
  parado: 'parado',
  /** Selling, with less exposure. */
  penalizado: 'penalizado',
  /** The marketplace removed it; there is no way back. */
  removido: 'removido',
  /** The marketplace reports an error and has not acted on it. */
  erro: 'erro',
} as const satisfies Record<string, EfeitoProblemaAnuncio>;

export const SITUACAO_PROBLEMA_ANUNCIO_LABELS = {
  aberto: 'Aberto',
  ignorado: 'Ignorado',
  resolvido: 'Resolvido',
} as const;
export const situacaoProblemaAnuncioSchema = z
  .enum(['aberto', 'ignorado', 'resolvido'])
  .meta({ labels: SITUACAO_PROBLEMA_ANUNCIO_LABELS });
export type SituacaoProblemaAnuncio = z.infer<typeof situacaoProblemaAnuncioSchema>;
/** Named members of {@link situacaoProblemaAnuncioSchema}. */
export const SITUACAO_PROBLEMA_ANUNCIO = {
  aberto: 'aberto',
  ignorado: 'ignorado',
  resolvido: 'resolvido',
} as const satisfies Record<string, SituacaoProblemaAnuncio>;

/* -------------------------------------------------------------------------- */
/*                                The document                                */
/* -------------------------------------------------------------------------- */

export const detalheProblemaAnuncioSchema = z.object({
  /** The marketplace's own code, or ours when it sent none. */
  codigo: z.string().nullable().default(null),
  motivo: z.string().nullable().default(null),
  /** How to fix it. `null` = the marketplace gave no remedy. */
  remedio: z.string().nullable().default(null),
  secoes: z.array(z.string()).default([]),
  evidencias: z.array(z.string()).default([]),
  prazo: millisSinceEpoch().nullable().default(null),
});
export type DetalheProblemaAnuncio = z.infer<typeof detalheProblemaAnuncioSchema>;

/** The longest reason an operator may give for hiding a row. */
export const MAX_MOTIVO_IGNORAR_PROBLEMA = 300;
/** Retention of a resolved row (`TTL_POLICIES`). */
export const RETENCAO_PROBLEMA_ANUNCIO_DIAS = 90;

export const problemaAnuncioSchema = z.object({
  canal: canalProblemaAnuncioSchema.describe('Canal'),
  /** `integracao` document id. */
  contaId: z.string().min(1).describe('Conta'),
  /** ML item id, Shopee `item_id` as a string, or Amazon seller SKU. */
  anuncioId: z.string().min(1).describe('Anúncio'),
  /** The produto whose screen shows this listing (the PARENT of a variation). */
  produtoId: z.string().min(1).describe('Produto (id)'),
  produtoNome: z.string().nullable().default(null).describe('Produto'),
  sku: z.string().nullable().default(null).describe('SKU'),
  /**
   * The listing's link document under `produtoId`, which the "Reverificar" routes
   * ask for (Amazon has none, and uses it to tell WHICH link lost the SKU).
   */
  linkDocId: z.string().nullable().default(null).describe('Vínculo'),

  efeito: efeitoProblemaAnuncioSchema.describe('Efeito'),
  /** Sorted and unique — half of {@link assinaturaDoProblema}. */
  codigos: z.array(z.string()).default([]).describe('Códigos'),
  problemas: z.array(detalheProblemaAnuncioSchema).default([]).describe('Motivos'),
  /** `false` = the marketplace reports a problem whose reason nobody has read yet. */
  motivoLido: z.boolean().default(true).describe('Motivo lido'),
  /** The marketplace is reviewing it; the row stays open meanwhile. */
  emAnalise: z.boolean().default(false).describe('Em análise'),
  /** The earliest deadline among `problemas`. */
  prazo: millisSinceEpoch('Prazo').nullable().default(null),

  situacao: situacaoProblemaAnuncioSchema.describe('Situação'),
  /** When this occurrence started; moves only when the row opens again. */
  detectadoEm: millisSinceEpoch('Detectado em'),
  atualizadoEm: millisSinceEpoch('Atualizado em'),
  resolvidoEm: millisSinceEpoch('Resolvido em').nullable().default(null),
  ignorado: z
    .object({
      motivo: z.string().min(1).max(MAX_MOTIVO_IGNORAR_PROBLEMA),
      /** Uid of the operator. */
      por: z.string().min(1),
      em: millisSinceEpoch(),
      /** {@link assinaturaDoProblema} at that moment: a different one reopens the row. */
      assinatura: z.string(),
    })
    .nullable()
    .default(null)
    .describe('Ignorado'),
  /** Stamped only while `resolvido`, and cleared on reopening. */
  expiraEm: ttlExpiry().nullable().optional(),
});
export type ProblemaAnuncio = z.infer<typeof problemaAnuncioSchema>;

export const PROBLEMAS_ANUNCIO_COLLECTION_PATH = 'problemasAnuncio';

export const problemaAnuncioMeta: CollectionMetadata = {
  collectionPath: PROBLEMAS_ANUNCIO_COLLECTION_PATH,
  permissions: {
    read: PERM_PRODUTO_READ,
    write: PERM_PRODUTO_WRITE,
    delete: PERM_PRODUTO_DELETE,
  },
  // Written by the channel triggers and by the `ignorarProblemasAnuncio`
  // callable, never by a browser: hiding a row must record what was hidden.
  serverOwned: true,
  defaultQuery: {
    where: [{ field: 'situacao', value: SITUACAO_PROBLEMA_ANUNCIO.aberto }],
    orderBy: [{ field: 'detectadoEm', direction: 'desc' }],
    limit: 50,
  },
};

export const problemaAnuncio = { schema: problemaAnuncioSchema, meta: problemaAnuncioMeta };

/* -------------------------------------------------------------------------- */
/*                             Identity + signature                           */
/* -------------------------------------------------------------------------- */

export interface AlvoProblemaAnuncio {
  canal: CanalProblemaAnuncio;
  contaId: string;
  anuncioId: string;
}

/**
 * The document id of one listing's row. Injective, unlike `chaveDeAviso`: an
 * Amazon seller SKU may hold `/`, `.` or `:`, and folding them would put two
 * listings on one row.
 */
export function idProblemaAnuncio({ canal, contaId, anuncioId }: AlvoProblemaAnuncio): string {
  return [canal, contaId, anuncioId].map((p) => encodeURIComponent(p)).join(':');
}

/**
 * What makes two readings the SAME problem: the effect and the codes. Text and
 * deadlines are left out, so a reworded reason does not bring back a row the
 * operator hid. Codes are compared exactly (case included).
 */
export function assinaturaDoProblema(p: {
  efeito: EfeitoProblemaAnuncio;
  codigos: readonly string[];
}): string {
  return JSON.stringify([p.efeito, ...codigosOrdenados(p.codigos)]);
}

function codigosOrdenados(codigos: readonly string[]): string[] {
  return [...new Set(codigos)].sort();
}

/* -------------------------------------------------------------------------- */
/*                    The `ignorarProblemasAnuncio` callable                  */
/* -------------------------------------------------------------------------- */

/** The export name in apps/functions IS the deployed name the browser calls. */
export const IGNORAR_PROBLEMAS_ANUNCIO_CALLABLE = 'ignorarProblemasAnuncio';
/** Rows per call. */
export const MAX_PROBLEMAS_POR_COMANDO = 100;

const idDaLinhaSchema = z
  .string()
  .min(1)
  .max(1500)
  .regex(/^[^/]+$/);

/** `reabrir` undoes `ignorar`. */
export const comandoProblemasAnuncioSchema = z.discriminatedUnion('acao', [
  z.object({
    acao: z.literal('ignorar'),
    motivo: z.string().trim().min(1).max(MAX_MOTIVO_IGNORAR_PROBLEMA),
    itens: z
      .array(
        z.object({
          id: idDaLinhaSchema,
          /** {@link assinaturaDoProblema} of the row on the operator's screen. */
          assinatura: z.string().min(1),
        }),
      )
      .min(1)
      .max(MAX_PROBLEMAS_POR_COMANDO),
  }),
  z.object({
    acao: z.literal('reabrir'),
    itens: z
      .array(z.object({ id: idDaLinhaSchema }))
      .min(1)
      .max(MAX_PROBLEMAS_POR_COMANDO),
  }),
]);
export type ComandoProblemasAnuncio = z.infer<typeof comandoProblemasAnuncioSchema>;

export const resultadoAcaoProblemaAnuncioSchema = z.enum([
  'aplicado',
  'sem-mudanca',
  'mudou',
  'resolvido',
  'inexistente',
]);
export type ResultadoAcaoProblemaAnuncio = z.infer<typeof resultadoAcaoProblemaAnuncioSchema>;
/** Named members of {@link resultadoAcaoProblemaAnuncioSchema}. */
export const RESULTADO_ACAO_PROBLEMA_ANUNCIO = {
  aplicado: 'aplicado',
  /** Already in the requested state. */
  semMudanca: 'sem-mudanca',
  /** The problem is no longer the one on the operator's screen. */
  mudou: 'mudou',
  resolvido: 'resolvido',
  inexistente: 'inexistente',
} as const satisfies Record<string, ResultadoAcaoProblemaAnuncio>;

export const respostaProblemasAnuncioSchema = z.object({
  resultados: z.array(z.object({ id: z.string(), resultado: resultadoAcaoProblemaAnuncioSchema })),
});
export type RespostaProblemasAnuncio = z.infer<typeof respostaProblemasAnuncioSchema>;

/* -------------------------------------------------------------------------- */
/*                                  Readings                                  */
/* -------------------------------------------------------------------------- */

export type ConteudoProblemaAnuncio = Pick<
  ProblemaAnuncio,
  'efeito' | 'codigos' | 'problemas' | 'motivoLido' | 'prazo'
>;

/** What one look at a listing says. */
export type LeituraProblemaAnuncio =
  | { readonly tipo: 'problema'; readonly conteudo: ConteudoProblemaAnuncio }
  /** The marketplace is still deciding: opens nothing, closes nothing. */
  | { readonly tipo: 'em-analise' }
  | { readonly tipo: 'saudavel' }
  /** The listing ended without the marketplace removing it. */
  | { readonly tipo: 'encerrado' }
  /** Nobody has read this listing. Changes nothing. */
  | { readonly tipo: 'nao-lido' };

/** Bounds on provider text, so one row can never outgrow a document. */
const MAX_TEXTO = 1000;
const MAX_PROBLEMAS = 20;
const MAX_ITENS = 20;

function texto(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  const limpo = valor.replace(/\s+/g, ' ').trim();
  if (limpo === '') return null;
  return limpo.length > MAX_TEXTO ? `${limpo.slice(0, MAX_TEXTO - 1)}…` : limpo;
}

function textos(valor: unknown): string[] {
  if (!Array.isArray(valor)) return [];
  return valor
    .map(texto)
    .filter((t) => t !== null)
    .slice(0, MAX_ITENS);
}

function detalhe(parcial: Partial<DetalheProblemaAnuncio>): DetalheProblemaAnuncio {
  return {
    codigo: null,
    motivo: null,
    remedio: null,
    secoes: [],
    evidencias: [],
    prazo: null,
    ...parcial,
  };
}

function problema(
  efeito: EfeitoProblemaAnuncio,
  problemas: DetalheProblemaAnuncio[],
  motivoLido = true,
): LeituraProblemaAnuncio {
  const prazos = problemas.map((p) => p.prazo).filter((p) => p !== null);
  return {
    tipo: 'problema',
    conteudo: {
      efeito,
      codigos: codigosOrdenados(problemas.map((p) => p.codigo).filter((c) => c !== null)),
      problemas: problemas.slice(0, MAX_PROBLEMAS),
      motivoLido,
      prazo: prazos.length === 0 ? null : Math.min(...prazos),
    },
  };
}

/** Every well-formed element of a stored array; anything else is skipped. */
function lidos<T>(schema: z.ZodType<T>, valor: unknown): T[] {
  if (!Array.isArray(valor)) return [];
  return valor.flatMap((v) => {
    const lido = schema.safeParse(v);
    return lido.success ? [lido.data] : [];
  });
}

type Documento = Readonly<Record<string, unknown>>;

/** The `sub_status` values under which ML demotes a listing that is still up. */
const SUB_STATUS_PENALIZADO_ML: ReadonlySet<string> = new Set([
  'moderation_penalty',
  'poor_quality_thumbnail',
  'warning',
]);

/**
 * Read a Mercado Livre link (parent or variation: both store ML's raw
 * `status`/`sub_status` beside `moderacoes`).
 *
 * ⚠️ `paused` + `moderation_penalty` is ML's own pause, so the listing is
 * `parado`. With `out_of_stock` beside it the pause has another cause and it
 * stays `penalizado`; otherwise every stock-out would look like a new problem
 * and bring back a hidden row.
 */
export function problemaDoLinkMl(link: Documento): LeituraProblemaAnuncio {
  const status = typeof link.status === 'string' ? link.status : null;
  if (status === null) return { tipo: 'nao-lido' };
  const sub = Array.isArray(link.sub_status)
    ? link.sub_status.filter((s): s is string => typeof s === 'string')
    : [];

  if (moderacaoRemoveuAnuncio(status, sub)) {
    return problemaMl(EFEITO_PROBLEMA_ANUNCIO.removido, link, ['forbidden']);
  }
  if (moderacaoAguardaCorrecao(status, sub)) {
    return problemaMl(
      EFEITO_PROBLEMA_ANUNCIO.parado,
      link,
      sub.filter((s) => moderacaoAguardaCorrecao(status, [s])),
    );
  }
  if (status === 'under_review') return { tipo: 'em-analise' };
  if (status === 'closed') return { tipo: 'encerrado' };

  const penalidades = sub.filter((s) => SUB_STATUS_PENALIZADO_ML.has(s));
  if (penalidades.length === 0) return { tipo: 'saudavel' };
  const pausadoPeloMl =
    status === 'paused' && sub.includes('moderation_penalty') && !sub.includes('out_of_stock');
  return problemaMl(
    pausadoPeloMl ? EFEITO_PROBLEMA_ANUNCIO.parado : EFEITO_PROBLEMA_ANUNCIO.penalizado,
    link,
    penalidades,
  );
}

function problemaMl(
  efeito: EfeitoProblemaAnuncio,
  link: Documento,
  subStatus: string[],
): LeituraProblemaAnuncio {
  const moderacoes = lidos<MlModeracao>(mlModeracaoSchema, link.moderacoes);
  const [codigoReserva = null] = subStatus;
  if (moderacoes.length === 0) {
    return problema(
      efeito,
      subStatus.map((codigo) => detalhe({ codigo })),
      // `null` = nobody asked ML why; `[]` = asked, and ML had no text.
      Array.isArray(link.moderacoes),
    );
  }
  return problema(
    efeito,
    moderacoes.map((m) =>
      detalhe({
        codigo: m.nome ?? codigoReserva,
        motivo: texto(m.motivo),
        remedio: texto(m.remedio),
        secoes: textos(m.secoes),
        evidencias: textos(m.evidencias),
      }),
    ),
  );
}

/** The Shopee listing this link speaks for, or `null` (a draft). */
export function anuncioDoLinkShopee(link: Documento): string | null {
  const itemId = itemIdEnderecavelShopee(link.item_id);
  return itemId === null ? null : String(itemId);
}

/** Who a Shopee row belongs to: the link document itself (Shopee has no member links). */
export function donoDoLinkShopee(
  documento: { readonly produtoId: string; readonly linkDocId: string },
  link: Documento,
): { produtoId: string; linkDocId: string; sku: string | null } {
  return {
    produtoId: documento.produtoId,
    linkDocId: documento.linkDocId,
    sku: typeof link.sku === 'string' && link.sku !== '' ? link.sku : null,
  };
}

/** Codes of ours, for a Shopee problem that arrives without a `violation_type`. */
export const CODIGO_PROBLEMA_SHOPEE = {
  violacao: 'violacao',
  deboost: 'deboost',
  agendamentoFalhou: 'agendamento-falhou',
} as const;

/**
 * Read a Shopee link (`prodshopee`).
 *
 * ⚠️ `estadoAnuncio: 'removido'` also covers a listing the SELLER deleted and one
 * that is simply absent, so only a stored `item_status` of `SHOPEE_DELETE`
 * counts as removed by Shopee.
 *
 * ⚠️ Nothing ever clears `agendamentoFalhouEm`: it counts only while the listing
 * is not live and no publish succeeded after it.
 */
export function problemaDoLinkShopee(link: Documento): LeituraProblemaAnuncio {
  const lido = estadoAnuncioShopeeSchema.safeParse(link.estadoAnuncio);
  if (!lido.success || lido.data === ESTADO_ANUNCIO_SHOPEE.desconhecido) {
    return { tipo: 'nao-lido' };
  }
  const estado = lido.data;
  const violacoes = lidos<ShopeeViolacao>(shopeeViolacaoSchema, link.violations).map((v) =>
    detalhe({
      codigo:
        v.violation_type ??
        (v.kind === 'deboost' ? CODIGO_PROBLEMA_SHOPEE.deboost : CODIGO_PROBLEMA_SHOPEE.violacao),
      motivo: texto(v.violation_reason),
      remedio: texto(v.suggestion),
      evidencias: textos(v.suggested_category?.map((c) => c.category_name)),
      prazo: v.fix_deadline_time !== null && v.fix_deadline_time > 0 ? v.fix_deadline_time : null,
    }),
  );
  const ou = (codigo: string) => (violacoes.length > 0 ? violacoes : [detalhe({ codigo })]);

  if (estado === ESTADO_ANUNCIO_SHOPEE.removido) {
    return link.item_status === SHOPEE_ITEM_STATUS.shopeeDelete
      ? problema(EFEITO_PROBLEMA_ANUNCIO.removido, ou(SHOPEE_ITEM_STATUS.shopeeDelete))
      : { tipo: 'encerrado' };
  }
  if (estado === ESTADO_ANUNCIO_SHOPEE.emRevisao) return { tipo: 'em-analise' };
  if (estado === ESTADO_ANUNCIO_SHOPEE.banido) {
    return problema(EFEITO_PROBLEMA_ANUNCIO.parado, ou(CODIGO_PROBLEMA_SHOPEE.violacao));
  }
  if (estado !== ESTADO_ANUNCIO_SHOPEE.ativo && agendamentoFalhou(link)) {
    return problema(EFEITO_PROBLEMA_ANUNCIO.parado, [
      detalhe({ codigo: CODIGO_PROBLEMA_SHOPEE.agendamentoFalhou }),
      ...violacoes,
    ]);
  }
  if (violacoes.length > 0 || link.deboost === true) {
    return problema(EFEITO_PROBLEMA_ANUNCIO.penalizado, ou(CODIGO_PROBLEMA_SHOPEE.deboost));
  }
  return { tipo: 'saudavel' };
}

function agendamentoFalhou(link: Documento): boolean {
  const falhouEm = link.agendamentoFalhouEm;
  if (typeof falhouEm !== 'number') return false;
  const publicacao = link.ultimaPublicacao;
  const publicadoEm =
    publicacao !== null && typeof publicacao === 'object' && 'em' in publicacao
      ? publicacao.em
      : null;
  return typeof publicadoEm !== 'number' || publicadoEm <= falhouEm;
}

/** One Amazon listing issue, as `issues[]` of the Listings Items API sends it. */
export const issueAmazonDoProblemaSchema = z.object({
  code: z.string().nullish(),
  message: z.string().nullish(),
  severity: z.string().nullish(),
  attributeNames: z.array(z.string()).nullish(),
  enforcements: z
    .object({
      actions: z.array(z.object({ action: z.string().nullish() })).nullish(),
      exemption: z
        .object({ status: z.string().nullish(), expiryDate: z.string().nullish() })
        .nullish(),
    })
    .nullish(),
});
type IssueAmazonDoProblema = z.infer<typeof issueAmazonDoProblemaSchema>;

const EFEITO_DA_ACAO_AMAZON: ReadonlyMap<string, EfeitoProblemaAnuncio> = new Map([
  ['CATALOG_ITEM_REMOVED', EFEITO_PROBLEMA_ANUNCIO.removido],
  ['LISTING_SUPPRESSED', EFEITO_PROBLEMA_ANUNCIO.parado],
  ['SEARCH_SUPPRESSED', EFEITO_PROBLEMA_ANUNCIO.penalizado],
  ['ATTRIBUTE_SUPPRESSED', EFEITO_PROBLEMA_ANUNCIO.penalizado],
]);

/** Worst first: a listing with several problems is filed under the first that applies. */
const GRAVIDADE: readonly EfeitoProblemaAnuncio[] = [
  EFEITO_PROBLEMA_ANUNCIO.removido,
  EFEITO_PROBLEMA_ANUNCIO.parado,
  EFEITO_PROBLEMA_ANUNCIO.penalizado,
  EFEITO_PROBLEMA_ANUNCIO.erro,
];

function piorEfeito(efeitos: readonly EfeitoProblemaAnuncio[]): EfeitoProblemaAnuncio | null {
  return GRAVIDADE.find((e) => efeitos.includes(e)) ?? null;
}

/**
 * The effect of one issue, or `null` for a warning Amazon has not acted on.
 * Actions count only once Amazon applies them: while an exemption lasts, an
 * ERROR stays an `erro`, and the end of the exemption is its deadline.
 */
function lerIssueAmazon(
  issue: IssueAmazonDoProblema,
  agoraMs: number,
): { efeito: EfeitoProblemaAnuncio; prazo: number | null } | null {
  const isencao = issue.enforcements?.exemption;
  const fimMs =
    isencao?.status === 'EXEMPT_UNTIL_EXPIRY_DATE' ? coerceToMillis(isencao.expiryDate) : null;
  const isento =
    isencao?.status === 'EXEMPT' ||
    (isencao?.status === 'EXEMPT_UNTIL_EXPIRY_DATE' && (fimMs === null || agoraMs < fimMs));
  const acoes = (issue.enforcements?.actions ?? []).flatMap((a) => {
    const efeito = EFEITO_DA_ACAO_AMAZON.get(a.action ?? '');
    return efeito === undefined ? [] : [efeito];
  });
  const aplicado = isento ? null : piorEfeito(acoes);
  if (aplicado !== null) return { efeito: aplicado, prazo: null };
  if (issue.severity !== 'ERROR') return null;
  return { efeito: EFEITO_PROBLEMA_ANUNCIO.erro, prazo: isento ? fimMs : null };
}

/**
 * Read the issues Amazon returned for one SKU. The caller calls this ONLY for a
 * SKU Amazon answered: an absent `issues` array there means "none", while a SKU
 * that was not read must not reach this function at all.
 */
export function problemaDoListingAmazon(issues: unknown, agoraMs: number): LeituraProblemaAnuncio {
  const relevantes = lidos<IssueAmazonDoProblema>(issueAmazonDoProblemaSchema, issues).flatMap(
    (issue) => {
      const lido = lerIssueAmazon(issue, agoraMs);
      return lido === null ? [] : [{ issue, ...lido }];
    },
  );
  const efeito = piorEfeito(relevantes.map((r) => r.efeito));
  if (efeito === null) return { tipo: 'saudavel' };
  return problema(
    efeito,
    // Worst first, so the cap never hides the reason the row was filed under.
    [...relevantes]
      .sort((a, b) => GRAVIDADE.indexOf(a.efeito) - GRAVIDADE.indexOf(b.efeito))
      .map(({ issue, prazo }) =>
        detalhe({
          codigo: issue.code ?? null,
          motivo: texto(issue.message),
          secoes: textos(issue.attributeNames),
          prazo,
        }),
      ),
  );
}
