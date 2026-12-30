import { z } from 'zod';
import { RECURSO_URI_LI, idDoRecursoLi } from './catalogoLojaIntegrada';
import { registroFotosLiSchema } from './fotosLojaIntegrada';
import { contaIdLiSchema } from './notificacaoLojaIntegrada';
import { contaDoLinkLi, vinculoPublicadoLi } from './produto/collection/lojaIntegradaLink';
import { millisSinceEpoch } from './shared/datetime';
import {
  idDocumentoEstoqueLiSchema,
  idExecucaoEstoqueLiSchema,
  idProdutoLiTextoSchema,
} from './sincEstoqueLojaIntegrada';

/**
 * `anunciosLojaIntegrada/{contaId}:{produtoId}` (TOP-LEVEL): what the ERP knows about one product's
 * listing in one Loja Integrada store (master plan step 11). ONE document per conta and ROOT
 * produto, for the job that sends it (`execucao`, `passo`, `membros`), for what a person typed on
 * the card (`ficha`) and for the facts the next job needs (`ocultos`, `intencao`, `emEscrita`,
 * `fotos`, …).
 *
 * The facts outlive a job. One that names a store id counts only while the produto's link still
 * names it (`vinculoNomeiaLi`), so an unlinked product starts clean.
 *
 * Two people and a task may write here, so every write is a patch under the `lastUpdateTime` of its
 * own read. For that patch the schema is unrefined, and a map is always written WHOLE: an ERP id may
 * hold a dot, which a field path would split. Codes are plain strings, so an older build still reads
 * a document with a newer code.
 *
 * Admin-only: not in `ALL_DOMAINS`, no Meta, so no rule lets a client read it. Every stamp is in
 * milliseconds.
 */

export const COLECAO_ANUNCIO_LI = 'anunciosLojaIntegrada';

/**
 * The document id of one listing. A conta id has no `:`, so it splits back in one way. Throws
 * `RangeError` on a part, or a result, that is no document id.
 */
export function idAnuncioLi(contaId: string, produtoId: string): string {
  const id = `${contaId}:${produtoId}`;
  if (
    !contaIdLiSchema.safeParse(contaId).success ||
    !idDocumentoEstoqueLiSchema.safeParse(produtoId).success ||
    !idDocumentoEstoqueLiSchema.safeParse(id).success
  ) {
    throw new RangeError('idAnuncioLi: contaId ou produtoId inválido');
  }
  return id;
}

/* -------------------------------------------------------------------------- */
/*                                 The job's words                             */
/* -------------------------------------------------------------------------- */

/** What a person asked for. */
export const acaoAnuncioLiSchema = z.enum(['enviar', 'pausar', 'reativar']);
export type AcaoAnuncioLi = z.infer<typeof acaoAnuncioLiSchema>;

/** Named members of {@link acaoAnuncioLiSchema} — see `delfrance/prefer-schema-enum`. */
export const ACAO_ANUNCIO_LI = {
  enviar: 'enviar',
  pausar: 'pausar',
  reativar: 'reativar',
} as const satisfies Record<string, AcaoAnuncioLi>;

/**
 * Where the job stands. `rascunho`: only the card was saved, nothing ran. `simulado`: it ended with
 * changes a dry run did not send. When the valve turned to dry run midway, others were sent before.
 */
export const estadoAnuncioLiSchema = z.enum([
  'rascunho',
  'executando',
  'concluido',
  'erro',
  'simulado',
]);
export type EstadoAnuncioLi = z.infer<typeof estadoAnuncioLiSchema>;

/** Named members of {@link estadoAnuncioLiSchema} — see `delfrance/prefer-schema-enum`. */
export const ESTADO_ANUNCIO_LI = {
  rascunho: 'rascunho',
  executando: 'executando',
  concluido: 'concluido',
  erro: 'erro',
  simulado: 'simulado',
} as const satisfies Record<string, EstadoAnuncioLi>;

/** The steps of a job, one task each. */
export const etapaAnuncioLiSchema = z.enum([
  'conferir-cadastro',
  'criar',
  'preco',
  'estoque',
  'mostrar',
  'corpo',
  'conferir-orfao',
  'foto',
  'conferir-fotos',
  'apagar-foto',
  'gate',
  'conferir-filho',
  'mostrar-pai',
  'pausar',
]);
export type EtapaAnuncioLi = z.infer<typeof etapaAnuncioLiSchema>;

/** Named members of {@link etapaAnuncioLiSchema} — see `delfrance/prefer-schema-enum`. */
export const ETAPA_ANUNCIO_LI = {
  conferirCadastro: 'conferir-cadastro',
  criar: 'criar',
  preco: 'preco',
  estoque: 'estoque',
  mostrar: 'mostrar',
  corpo: 'corpo',
  conferirOrfao: 'conferir-orfao',
  foto: 'foto',
  conferirFotos: 'conferir-fotos',
  apagarFoto: 'apagar-foto',
  gate: 'gate',
  conferirFilho: 'conferir-filho',
  mostrarPai: 'mostrar-pai',
  pausar: 'pausar',
} as const satisfies Record<string, EtapaAnuncioLi>;

/* -------------------------------------------------------------------------- */
/*                                    The card                                 */
/* -------------------------------------------------------------------------- */

const idLiSchema = z.number().int().positive();
const contagemSchema = z.number().int().nonnegative();

/** The most categories one product takes here. */
export const MAX_CATEGORIAS_FICHA_LI = 50;

/** The longest own description, in characters. At 3 bytes each it still fits the document. */
export const MAX_DESCRICAO_FICHA_LI = 200_000;

/**
 * What a person picked or typed on the card. `null` = "keep the store's". Only the routes write it,
 * and a job never clears it. The composed description is never stored: each send builds it again.
 */
export const fichaAnuncioLiSchema = z.object({
  /** The whole path, root first, as picked. */
  categorias: z.array(idLiSchema).min(1).max(MAX_CATEGORIAS_FICHA_LI).nullable().default(null),
  marca: idLiSchema.nullable().default(null),
  destaque: z.boolean().nullable().default(null),
  usado: z.boolean().nullable().default(null),
  /** This store's own text. Without one the ERP's goes. */
  descricao: z.string().max(MAX_DESCRICAO_FICHA_LI).nullable().default(null),
});
export type FichaAnuncioLi = z.infer<typeof fichaAnuncioLiSchema>;

const CAMPOS_DA_FICHA = fichaAnuncioLiSchema.keyof().options;

/**
 * The fields the two cards do not agree on, in the card's own order. Exact, the categories in order.
 *
 * Equal: a description `null` and `''`. Distinct: `[1, 2]` and `[2, 1]`; `null` and `false`; a text
 * with one space more.
 */
export function camposDiferentesFichaLi(
  a: FichaAnuncioLi,
  b: FichaAnuncioLi,
): readonly (keyof FichaAnuncioLi)[] {
  const deA = a.categorias ?? [];
  const deB = b.categorias ?? [];
  const iguais = {
    categorias: deA.length === deB.length && deA.every((id, i) => id === deB[i]),
    marca: a.marca === b.marca,
    destaque: a.destaque === b.destaque,
    usado: a.usado === b.usado,
    descricao: (a.descricao ?? '') === (b.descricao ?? ''),
  } satisfies Record<keyof FichaAnuncioLi, boolean>;
  return CAMPOS_DA_FICHA.filter((campo) => !iguais[campo]);
}

/** Are the two cards the same, by {@link camposDiferentesFichaLi}? */
export function mesmaFichaLi(a: FichaAnuncioLi, b: FichaAnuncioLi): boolean {
  return camposDiferentesFichaLi(a, b).length === 0;
}

/**
 * Would this save put an OLD card back? `vistaEm` is the `fichaEm` the page was opened with. Both
 * must hold: another save came in between, and it stored other values. So a repeated click after a
 * lost answer passes, and an old tab does not.
 */
export function fichaDesatualizadaLi(e: {
  readonly vistaEm: number | null;
  readonly guardadaEm: number | null;
  readonly guardada: FichaAnuncioLi | null;
  readonly enviada: FichaAnuncioLi;
}): boolean {
  return (
    e.vistaEm !== e.guardadaEm && (e.guardada === null || !mesmaFichaLi(e.guardada, e.enviada))
  );
}

type Documento = Readonly<Record<string, unknown>>;

function ehObjeto(v: unknown): v is Documento {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** An OWN property only: an inherited one is not stored data. `null` and absent are one answer. */
function proprio(o: Documento, chave: string): unknown {
  return (Object.hasOwn(o, chave) ? o[chave] : null) ?? null;
}

/** A link's categories, whole or not at all: never a shorter path than the stored one. */
function categoriasDoLink(link: Documento): number[] | null {
  const uris = proprio(link, 'categorias');
  if (!Array.isArray(uris)) return null;
  const ids = new Set<number>();
  for (const uri of uris as readonly unknown[]) {
    const id = idDoRecursoLi(uri, RECURSO_URI_LI.categoria);
    if (id === null) return null;
    ids.add(id);
  }
  return ids.size === 0 || ids.size > MAX_CATEGORIAS_FICHA_LI ? null : [...ids];
}

/** The text typed on this link, blank or not, and whether a card can hold it. `null`: none. */
export function textoDoLinkLi(
  link: Documento,
): { readonly texto: string; readonly cabe: boolean } | null {
  const texto = proprio(link, 'descricao_html');
  if (typeof texto !== 'string' || texto === '') return null;
  return { texto, cabe: texto.length <= MAX_DESCRICAO_FICHA_LI };
}

/**
 * The card before its first save, from the produto's raw `produtolojaintegrada` documents: the
 * first value per field, over the documents of ONE source. Two store products are never mixed, and
 * a draft never fills a gap of a live link.
 *
 *  - linked: the documents of that store id. What they lack stays `null`, "keep the store's";
 *  - not linked: the old drafts. `usado` falls back to the produto's;
 *  - two ids, or one that does not read: the documents of the first stored id, for the unlink those
 *    ask for saves this card.
 */
export function fichaInicialLi(e: {
  readonly contaId: string;
  readonly links: readonly unknown[];
  readonly ehUsado: boolean | null;
}): FichaAnuncioLi {
  const vinculo = vinculoPublicadoLi(e.contaId, e.links);
  const daConta = e.links.filter(ehObjeto).filter((l) => contaDoLinkLi(l) === e.contaId);
  const primeiroId = daConta.map((l) => proprio(l, 'id')).find((id) => id !== null) ?? null;
  const idDaFonte = vinculo.tipo === 'vinculado' ? vinculo.idLi : primeiroId;
  const fonte = daConta.filter((l) => proprio(l, 'id') === idDaFonte);

  const primeiro = <T>(ler: (link: Documento) => T | null): T | null => {
    for (const link of fonte) {
      const valor = ler(link);
      if (valor !== null) return valor;
    }
    return null;
  };
  const booleano = (campo: string) =>
    primeiro((l) => {
      const v = proprio(l, campo);
      return typeof v === 'boolean' ? v : null;
    });
  return {
    categorias: primeiro(categoriasDoLink),
    marca: primeiro((l) => idDoRecursoLi(proprio(l, 'marca'), RECURSO_URI_LI.marca)),
    destaque: booleano('destaque'),
    usado: booleano('usado') ?? (vinculo.tipo === 'novo' ? e.ehUsado : null),
    descricao: primeiro((l) => {
      const lido = textoDoLinkLi(l);
      return lido?.cabe === true ? lido.texto : null;
    }),
  };
}

/* -------------------------------------------------------------------------- */
/*                                  The document                               */
/* -------------------------------------------------------------------------- */

/**
 * Fingerprints of a product taken right before one PUT, so a retry can tell a wiped field from a
 * slow store. The keys are `CampoProdutoLi` values, stored as plain text. A value is a hash, `null`
 * = the field was empty, no key = the store's answer did not say.
 */
const resumoDaEscritaLiSchema = z.object({
  /** Fields the PUT sends back as they were. */
  ecoados: z.record(z.string(), z.string().nullable()),
  /** Fields the PUT changes or sends again. */
  enviados: z.record(
    z.string(),
    z.object({ antes: z.string().nullable(), enviado: z.string().nullable() }),
  ),
  tinhaPreco: z.boolean(),
  estoqueGerenciado: z.boolean(),
});

const nomeDoCadastroLiSchema = z.object({ id: idLiSchema, nome: z.string().nullable() });

/** The most variations one store product takes (help-center article 5195150). */
export const MAX_VARIACOES_LI = 50;

export const anuncioLojaIntegradaSchema = z.object({
  /** Compared with the document's id on every read, like `produtoId`. */
  contaId: contaIdLiSchema,
  /** The ROOT produto. */
  produtoId: idDocumentoEstoqueLiSchema,

  // The job.
  acao: acaoAnuncioLiSchema,
  estado: estadoAnuncioLiSchema,
  /** One id per start. A task of another run stops. `null` = never ran. */
  execucao: idExecucaoEstoqueLiSchema.nullable().default(null),
  seq: contagemSchema.default(0),
  /**
   * Short waits of this run, over all its steps. A start sets it back to 0, and so does an Enviar
   * moving on to another member.
   */
  pausas: contagemSchema.default(0),
  /** A random id per task patch, so a write whose reply was lost is recognised as ours. */
  despacho: z.string().nullable().default(null),
  passo: z
    .object({
      produtoId: idDocumentoEstoqueLiSchema,
      etapa: etapaAnuncioLiSchema,
      /** Short waits of this step. */
      pausas: contagemSchema.default(0),
    })
    .nullable()
    .default(null),
  /** The main product and its variations, as the first task of the run found them. */
  membros: z
    .array(
      z.object({
        produtoId: idDocumentoEstoqueLiSchema,
        idLi: idLiSchema.nullable(),
        feito: z.boolean(),
        pular: z.array(etapaAnuncioLiSchema),
      }),
    )
    .max(MAX_VARIACOES_LI + 1)
    .default([]),
  /** The click's two choices. */
  opcoes: z
    .object({ mostrar: z.boolean(), baixarPreco: z.boolean() })
    .default({ mostrar: false, baixarPreco: false }),
  /**
   * The SKU a person looked for in the store's panel and did not find. For this run only: every
   * Enviar start writes it, `null` included.
   */
  ausenciaConfirmada: z.string().nullable().default(null),
  /** The categories and brands this run looked up. `[]` = looked, and that list cannot be checked. */
  cadastro: z
    .object({
      categorias: z.array(nomeDoCadastroLiSchema).nullable(),
      marcas: z.array(nomeDoCadastroLiSchema).nullable(),
    })
    .nullable()
    .default(null),
  gate: z
    .object({ ids: z.array(idLiSchema), aConferir: z.array(idLiSchema), voltas: contagemSchema })
    .nullable()
    .default(null),
  /**
   * Store variations no ERP variation is linked to, by store id. `null` = the store lists it and
   * nobody read it yet: no variation is created while one is `null`.
   */
  orfaos: z
    .record(
      idProdutoLiTextoSchema,
      z
        .object({
          sku: z.string().nullable(),
          removido: z.boolean(),
          opcoes: z.array(z.object({ gradeId: idLiSchema, opcaoId: idLiSchema })),
        })
        .nullable(),
    )
    .nullable()
    .default(null),

  // The card.
  ficha: fichaAnuncioLiSchema.nullable().default(null),
  /** When a click last saved the card. `null` = nobody confirmed it yet. */
  fichaEm: millisSinceEpoch().nullable().default(null),
  /**
   * `fichaEm` of the card the last started Enviar took; no other action writes it. `null` = none
   * ever started. Never compare `fichaEm` with `atualizadoEm` for this: a Pausar moves that one too.
   */
  fichaEnviadaEm: millisSinceEpoch().nullable().default(null),

  // The facts.
  pausado: z.boolean().default(false),
  /**
   * What we created and have not shown yet: ERP id to store id. A variation leaves when its own step
   * shows it; the main product leaves when an Enviar shows it.
   */
  ocultos: z.record(idDocumentoEstoqueLiSchema, idLiSchema).default({}),
  /** A create whose answer we may have lost. */
  intencao: z
    .object({
      produtoId: idDocumentoEstoqueLiSchema,
      sku: z.string(),
      execucao: idExecucaoEstoqueLiSchema,
      despacho: z.string(),
      em: millisSinceEpoch(),
    })
    .nullable()
    .default(null),
  /** The PUTs whose result was not checked yet, by ERP id. */
  emEscrita: z
    .record(
      idDocumentoEstoqueLiSchema,
      z.object({
        idLi: idLiSchema,
        resumo: resumoDaEscritaLiSchema,
        vezes: contagemSchema,
        despacho: z.string(),
        em: millisSinceEpoch(),
      }),
    )
    .default({}),
  /**
   * Hashes of the description we sent and of how the store gave it back. Written only after a 2xx
   * of the write that carried the text.
   */
  descricaoNaLoja: z
    .object({ idLi: idLiSchema, enviada: z.string(), devolvida: z.string().nullable() })
    .nullable()
    .default(null),
  fotos: registroFotosLiSchema.nullable().default(null),

  // What the card shows.
  /** Written only as `null`: how far a run is stands in `membros`. */
  progresso: z.object({ feitos: contagemSchema, total: contagemSchema }).nullable().default(null),
  codigo: z.string().nullable().default(null),
  /** The action that wrote `codigo`: a later Pausar leaves an open Enviar error in place. */
  codigoDe: acaoAnuncioLiSchema.nullable().default(null),
  mensagem: z.string().nullable().default(null),
  /** One per member that failed, or the first ones a check of the family found. */
  problemas: z
    .array(
      z.object({
        produtoId: idDocumentoEstoqueLiSchema.nullable(),
        codigo: z.string(),
        mensagem: z.string(),
      }),
    )
    .max(MAX_VARIACOES_LI + 1)
    .default([]),
  /** One per code and `caso`. */
  avisos: z
    .array(
      z.object({
        codigo: z.string(),
        /** Tells two notes of one code apart: the flow, the reason or the field. */
        caso: z.string().nullable().default(null),
        mensagem: z.string(),
        /**
         * What the sentence was built from (SKUs, fields, changes), each once: a later task adds its
         * own and writes the sentence again.
         */
        itens: z.array(z.string()).default([]),
      }),
    )
    .max(20)
    .default([]),
  /** The main product's public address, as the store answered it. */
  url: z.string().nullable().default(null),
  /** The store id `url` is of: it counts only beside a link naming this one. */
  urlDe: idLiSchema.nullable().default(null),
  iniciadoEm: millisSinceEpoch().nullable().default(null),
  atualizadoEm: millisSinceEpoch().nullable().default(null),
});
export type AnuncioLojaIntegrada = z.infer<typeof anuncioLojaIntegradaSchema>;

/**
 * All the start of a Pausar or a Reativar reads. The functions deploy before the routes, so an older
 * route may meet a step or a photo phase it does not know, and a pause must not fail on that.
 */
export const cabecalhoAnuncioLiSchema = anuncioLojaIntegradaSchema.pick({
  contaId: true,
  produtoId: true,
  acao: true,
  estado: true,
  execucao: true,
  seq: true,
  pausado: true,
  ocultos: true,
  atualizadoEm: true,
});
export type CabecalhoAnuncioLi = z.infer<typeof cabecalhoAnuncioLiSchema>;
