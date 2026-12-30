import { z } from 'zod';
import { ACAO_ANUNCIO_LI, fichaAnuncioLiSchema } from './anuncioLojaIntegrada';
import { contaIdLiSchema } from './notificacaoLojaIntegrada';
import { linhaEnvioPrecoLiSchema, produtoSemEnvioPrecoLiSchema } from './precoManualLojaIntegrada';
import { idDocumentoEstoqueLiSchema } from './sincEstoqueLojaIntegrada';

/**
 * The wire contract of the Loja Integrada listing routes (master plan step 11), one copy for the
 * backend and `apps/web`.
 *
 * Requests are STRICT and complete: a missing card field is a 400, never "empty". Answers are
 * TOLERANT: an unknown key is dropped, and codes and modes are plain strings, so an older browser
 * reads a newer backend. Every refusal uses the shared error envelope
 * (`erroContaLojaIntegradaSchema`), whose `recusas` and `fichaEm` are for these routes.
 */

/** What a write valve allows, and the words `modo` carries in an answer. */
export type ModoLi = 'off' | 'dry-run' | 'on';

export const MODO_LI = {
  off: 'off',
  dryRun: 'dry-run',
  on: 'on',
} as const satisfies Record<string, ModoLi>;

/** What a person picked or typed: all five fields, each one or `null`. */
const fichaDoCorpoLiSchema = z.strictObject({
  categorias: fichaAnuncioLiSchema.shape.categorias.unwrap(),
  marca: fichaAnuncioLiSchema.shape.marca.unwrap(),
  destaque: fichaAnuncioLiSchema.shape.destaque.unwrap(),
  usado: fichaAnuncioLiSchema.shape.usado.unwrap(),
  descricao: fichaAnuncioLiSchema.shape.descricao.unwrap(),
});

/** `POST …/publicar`: save the card and start an Enviar. */
export const corpoPublicarLiSchema = z.strictObject({
  contaId: contaIdLiSchema,
  /** The ROOT produto. */
  produtoId: idDocumentoEstoqueLiSchema,
  ficha: fichaDoCorpoLiSchema,
  /** The `fichaEm` the page was opened with, in milliseconds. */
  fichaVistaEm: z.number().int().nonnegative().nullable(),
  opcoes: z.strictObject({ mostrar: z.boolean(), baixarPreco: z.boolean() }),
  /** The SKU a person looked for in the store's panel and did not find, as the card showed it. */
  confirmouAusencia: z.string().min(1).max(255).nullable().default(null),
});
export type CorpoPublicarLi = z.input<typeof corpoPublicarLiSchema>;

/** The 202 of `…/publicar`. */
export const respostaPublicarLiSchema = z.object({
  execucao: z.string(),
  modo: z.string(),
  fichaEm: z.number(),
});
export type RespostaPublicarLi = z.infer<typeof respostaPublicarLiSchema>;

/** The most selected produtos one `…/anuncio-status` request carries. */
export const MAX_PRODUTOS_ANUNCIO_STATUS_LI = 50;

/** `POST …/anuncio-status`: pause or show again. */
export const corpoAnuncioStatusLiSchema = z.strictObject({
  contaId: contaIdLiSchema,
  acao: z.union([z.literal(ACAO_ANUNCIO_LI.pausar), z.literal(ACAO_ANUNCIO_LI.reativar)]),
  produtoIds: z.array(idDocumentoEstoqueLiSchema).min(1).max(MAX_PRODUTOS_ANUNCIO_STATUS_LI),
});
export type CorpoAnuncioStatusLi = z.infer<typeof corpoAnuncioStatusLiSchema>;

/**
 * Its answer: one row per MAIN product, in the manual price push's shape without the key of a price
 * send's result. `produtoId` and `produtoNome` are the main product's, `solicitadoId` the first
 * selected produto that led to it; `idLi` is `null`.
 */
export const respostaAnuncioStatusLiSchema = z.object({
  contaId: z.string(),
  acao: z.string(),
  modo: z.string(),
  listings: z.array(linhaEnvioPrecoLiSchema.omit({ chaveResultado: true })),
  produtosSemEnvio: z.array(produtoSemEnvioPrecoLiSchema),
});
export type RespostaAnuncioStatusLi = z.infer<typeof respostaAnuncioStatusLiSchema>;
export type LinhaAnuncioStatusLi = RespostaAnuncioStatusLi['listings'][number];

/** The `motivo` of a row whose start did not say what it did: a doubt, although its result failed. */
export const MOTIVO_SEM_CONFIRMACAO_LI = 'sem-confirmacao';

/** The most variations one `…/desvincular` request names; a whole family has no limit. */
export const MAX_VARIACOES_DESVINCULAR_LI = 200;

/**
 * `POST …/desvincular`: delete the ERP's links of a whole family, or of some of its variations. The
 * main product is never unlinked alone.
 */
export const corpoDesvincularLiSchema = z.strictObject({
  contaId: contaIdLiSchema,
  /** The ROOT produto. */
  produtoId: idDocumentoEstoqueLiSchema,
  alvo: z.union([
    z.literal('familia'),
    z.array(idDocumentoEstoqueLiSchema).min(1).max(MAX_VARIACOES_DESVINCULAR_LI),
  ]),
});
export type CorpoDesvincularLi = z.infer<typeof corpoDesvincularLiSchema>;

/** Its answer: how many link documents this request deleted, 0 when none was left. */
export const respostaDesvincularLiSchema = z.object({ apagados: z.number().int().nonnegative() });
export type RespostaDesvincularLi = z.infer<typeof respostaDesvincularLiSchema>;

/** The card's `codigo` for a stored document no click can decide on: the read's own, no job's. */
export const CODIGO_ANUNCIO_ILEGIVEL_LI = 'documento-ilegivel';

/**
 * `GET …/conta/[id]/anuncio/[produtoId]`: what the card shows. A projection of the state document:
 * hashes and reservations stay in the backend. Each stored field is read on its own, so one that does
 * not read never hides the others: the Pausar button lives on this card.
 */
export const respostaAnuncioLiSchema = z.object({
  modo: z.string(),
  /**
   * This family's entry for the test list, whether it is listed or not; `null` while the valve is
   * `off`, or `on` for every product. Whether its sends are in test is `modo`.
   */
  chaveCanario: z.string().nullable(),
  emAndamento: z.boolean(),
  estado: z.string().nullable(),
  acao: z.string().nullable(),
  codigo: z.string().nullable(),
  codigoDe: z.string().nullable(),
  mensagem: z.string().nullable(),
  problemas: z.array(
    z.object({ produtoId: z.string().nullable(), codigo: z.string(), mensagem: z.string() }),
  ),
  avisos: z.array(z.object({ codigo: z.string(), mensagem: z.string() })),
  /**
   * How far a running Enviar is: of the main product and its variations (`total`), those it is done
   * with, a refused one included (`feitos`). `null`: none runs, or it has not listed them yet.
   */
  progresso: z.object({ feitos: z.number(), total: z.number() }).nullable(),
  pausado: z.boolean(),
  /** The first send reached its end: Reativar is enough to show the product. */
  primeiraTerminada: z.boolean(),
  /** The SKU of a create whose answer was lost, for "Já procurei no painel". */
  skuIncerto: z.string().nullable(),
  ficha: z.object({
    categorias: z.array(z.number()).nullable(),
    marca: z.number().nullable(),
    destaque: z.boolean().nullable(),
    usado: z.boolean().nullable(),
    descricao: z.string().nullable(),
  }),
  /** `null` = nobody confirmed these values yet. */
  fichaEm: z.number().nullable(),
  /** `fichaEm` of the card the last started Enviar took. A backend older than this leaves it out. */
  fichaEnviadaEm: z.number().nullable().default(null),
  url: z.string().nullable(),
  atualizadoEm: z.number().nullable(),
  vinculos: z.array(
    z.object({
      produtoId: z.string(),
      /** A `VinculoPublicadoLi` tipo. A reader takes an unknown one as linked, with a problem. */
      tipo: z.string(),
      idLi: z.number().nullable(),
      removido: z.boolean(),
    }),
  ),
  /** How many photos the ERP has for this product, the size chart's left out: at most 20. */
  fotosErp: z.number(),
  descricaoErp: z.string().nullable(),
  /** The size chart, a `TabelaDaDescricaoLi`. A reader takes an unknown `tipo` as `nao-encontrada`. */
  tabela: z.object({ tipo: z.string(), texto: z.string().nullable() }),
});
export type RespostaAnuncioLi = z.infer<typeof respostaAnuncioLiSchema>;
