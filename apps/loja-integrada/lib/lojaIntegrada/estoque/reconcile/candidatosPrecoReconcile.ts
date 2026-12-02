/**
 * What the daily reconcile's by-id PRICE store read decides (master plan step 13, PR 13-f2), PURE:
 * no I/O, no clock, nothing of the wire package at run time (its types only). The read itself — the
 * context, the call, the failures — is `faseLiPreco.ts`; everything it DECIDES is here, so it is
 * tested on its own and walked with the trigger's rules (`estrutura.test.ts`).
 *
 * ## The cursor and the batch
 *
 * The conta's cursor `reconcilePreco` (`sincPrecoLojaIntegrada.ts`) is THIS run's or none: one of
 * another `execucaoId` is replaced by a new one at bucket 0 ({@link cursorDoRunPrecoLi}). A batch
 * ({@link proximoLotePrecoLi}) walks the buckets in numeric order (`'00'`..`'31'`) and each bucket's
 * ids in numeric order (never lexical: `'9'` before `'10'`), strictly after the cursor, and asks at
 * most `lote` of them. Only a VALID entry with a target to send (`{ c, q }`) is askable; a held one
 * (`{ r }`), a parent, an ambiguous id, a duplicate and a shape the step does not send are never
 * asked. A valid entry with NO target is counted (`semAlvo`: the parents unit should have set one),
 * and so is a bucket of another run (its ids never asked). Those two are counted only when the
 * cursor SETTLES past them, recomputed for the span the call actually asked, so a halved retry
 * never counts one twice.
 *
 * ## One answered call
 *
 * Every asked id is classified by the shared price rules ({@link classificarLotePrecoLi}), against
 * the store row's RAW `cheio` and `promocional`:
 *
 * | Answer | Decided | Counted | Memory row |
 * | --- | --- | --- | --- |
 * | a row that already shows the target under the configured clear (`precoRefletidoLi`) | reflected | `avaliados`, `refletidos` | not kept |
 * | a row whose current price is unreadable (`decidirBaixaPrecoLi`; the wire refuses such a row, so no answer reaches it today) | unevaluated | `atualIlegivel` | kept (`mantidos`) |
 * | a row the target would LOWER, for a conta that may not lower | a refused lowering, sampled `nao-baixado` | `avaliados`, `naoBaixados` (and `baixadosNoErp` when the ERP target itself went down since the previous run) | not kept |
 * | any other row | a CANDIDATE `{ i, p, d, h }` | `avaliados`, `candidatos` | the queue phase's |
 * | not found, unanswered, unreadable, answered twice | never a candidate, never "no row" | `naoEncontrados`, `semResposta`, `ilegiveis`, `repetidos` | kept |
 *
 * `d` is the buyer price of the target minus the store's (`efetivoPrecoLi`), in integer centavos,
 * an empty store price read as 0: positive is UNDER-priced in the store, which goes first. It only
 * orders. `h` is the send's non-convergence key (`assinaturaEnvioPrecoLi`). A kept memory row is the
 * conta's row as read, copied unchanged — an id with no row keeps nothing.
 *
 * ## The byte-capped lists ({@link ListaCandidatosPrecoLi})
 *
 * Both lists live in the conta's root, beside the memory, so the root's 900 000-byte bound holds
 * them all. By Firestore's storage formula a candidate stores 51 bytes plus its three texts and a
 * memory row 48 plus its two (each a map with its own 32; an array adds nothing), always computed
 * by the shared measure. After every call, the root as stored with both lists empty (`base`) plus
 * every row stays within {@link LIMITE_BYTES_LISTAS_PRECO_LI}: the kept memory rows go in first; then
 * the candidates, the LOWEST-ordered dropped first while over (the smallest `d`, then the largest
 * id), each counted — found again the next night. A call whose kept rows alone do not fit is not
 * applied at all (`raiz-cheia`): the read of that conta ends there. The reserve under the document
 * bound ({@link FOLGA_BYTES_RAIZ_PRECO_LI}) holds what the root still gains after the last check of
 * a run — counters, one call's samples, the conta's end — so the checkpoint's per-document bound
 * never fires because of the lists.
 *
 * ## A failing call: halving
 *
 * A call that fails for its batch asks the FIRST HALF of the same ids next ({@link
 * decidirFalhaDeLotePrecoLi}: halved from the failing call's own size, not from `lote`, so a short
 * tail batch never wastes calls); an answered call doubles `lote` back, up to the one bound
 * ({@link LOTE_MAXIMO_PRECO_LI}). An id that still fails ALONE is skipped for the run (its memory
 * row kept, `lote` back at the bound); a SECOND such id ends the conta's read there, NOT settled.
 * Which failures halve, and when, is `faseLiPreco.ts`'s.
 *
 * ## The anomaly bound
 *
 * A finished read whose not-found plus unanswered ids pass max({@link
 * MINIMO_LEITURA_SUSPEITA_PRECO_LI}, {@link PERCENTUAL_LEITURA_SUSPEITA_PRECO_LI}% of the ids asked)
 * is suspicious ({@link limiteLeituraSuspeitaPrecoLi}: exactly at the bound passes). It blocks
 * nothing; the read logs it.
 */
import type { LeituraSetPrecoLi } from '@delfrance/integrations-loja-integrada';
import {
  type AlvoSnapshotPrecoLi,
  BALDES_SNAPSHOT_ESTOQUE_LI,
  type CandidatoPrecoLi,
  type EnviadoPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  type FormaPromoLimpaLi,
  MAX_IDS_SET_PRECO_LI,
  type ReconcileContaPrecoLi,
  type ValorPrecoLi,
  assinaturaEnvioPrecoLi,
  baldeSnapshotEstoqueLi,
  decidirBaixaPrecoLi,
  efetivoPrecoLi,
  envioDoAlvoSnapshotLi,
  precoRefletidoLi,
  valorDosCentavosSnapshotLi,
} from '@delfrance/schemas';

import { compararIdLi } from '../planoEstoqueLi';
import { bytesArmazenadosLi } from './bytesFirestoreLi';
import {
  type BaldeLeituraPrecoLi,
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
} from './estadoPrecoReconcile';
import { IDS_BALDES_SNAPSHOT_LI } from './snapshotReconcile';

/* -------------------------------------------------------------------------- */
/*                                 Constants                                  */
/* -------------------------------------------------------------------------- */

/** The most ids one call names: the schema's ONE bound, re-exported, never a copy. */
export const LOTE_MAXIMO_PRECO_LI = MAX_IDS_SET_PRECO_LI;

/** How many consecutive buckets one read-only load fetches. */
export const JANELA_BALDES_LEITURA_PRECO_LI = 4;

/** The most bucket loads one batch can need: every bucket, a window at a time. */
export const CARGAS_DE_BALDES_POR_LOTE_PRECO_LI = Math.ceil(
  BALDES_SNAPSHOT_ESTOQUE_LI / JANELA_BALDES_LEITURA_PRECO_LI,
);

/** The anomaly bound's floor (module header). */
export const MINIMO_LEITURA_SUSPEITA_PRECO_LI = 50;

/** The anomaly bound's share of the ids asked, in percent (module header). */
export const PERCENTUAL_LEITURA_SUSPEITA_PRECO_LI = 2;

/**
 * The bytes kept free under the per-document bound (module header, "The byte-capped lists"): what
 * the root may still gain after the lists' last check in a run.
 */
export const FOLGA_BYTES_RAIZ_PRECO_LI = 32 * 1024;

/** The bound the root with both lists is held to after every call (module header). */
export const LIMITE_BYTES_LISTAS_PRECO_LI =
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI - FOLGA_BYTES_RAIZ_PRECO_LI;

/**
 * Every counter the store read keeps in the conta's ROOT (`execucaoPreco.contadores`), one place.
 * The conta's refusals reuse the stock store phase's names (`faseLi.ts`).
 */
export const CONTADOR_LEITURA_PRECO_LI = {
  /** Requests sent (told by the context before each one). */
  chamadasPreco: 'chamadasPreco',
  /** Ids of ANSWERED calls. */
  pedidos: 'pedidos',
  avaliados: 'avaliados',
  refletidos: 'refletidos',
  candidatos: 'candidatos',
  candidatosDescartados: 'candidatosDescartados',
  naoBaixados: 'naoBaixados',
  baixadosNoErp: 'baixadosNoErp',
  atualIlegivel: 'atualIlegivel',
  naoEncontrados: 'naoEncontrados',
  semResposta: 'semResposta',
  ilegiveis: 'ilegiveis',
  repetidos: 'repetidos',
  naoPedidos: 'naoPedidos',
  semProduto: 'semProduto',
  naoEncontradosIlegiveis: 'naoEncontradosIlegiveis',
  metadesDeLote: 'metadesDeLote',
  idsPulados: 'idsPulados',
  leituraInterrompida: 'leituraInterrompida',
  pausas429: 'pausas429',
  limiteDeChamadas: 'limiteDeChamadas',
  recusasDaLoja: 'recusasDaLoja',
  semAlvo: 'semAlvo',
  baldesDeOutraExecucao: 'baldesDeOutraExecucao',
  raizCheia: 'raizCheia',
  memoriaIlegivel: 'memoriaIlegivel',
  leituraSuspeita: 'leituraSuspeita',
  /** The read FINISHED: every askable id asked and settled. */
  leituraCompleta: 'leituraCompleta',
  /** The read ended, finished or not: no unit reads this conta again in the run. */
  leituraEncerrada: 'leituraEncerrada',
  /** Shared with the slice's price failure rule (`despachoReconcile.ts`). */
  tentativasEsgotadas: 'tentativasEsgotadas',
} as const;

/** Every `motivo` the store read's lines carry. */
export const MOTIVO_LEITURA_PRECO_LI = {
  idsNaoLidos: 'ids-nao-lidos',
  respostasForaDoPedido: 'respostas-fora-do-pedido',
  entradaSemAlvo: 'entrada-sem-alvo',
  baldeDeOutraExecucao: 'balde-de-outra-execucao',
  leituraSuspeita: 'leitura-suspeita',
  raizPrecoCheia: 'raiz-preco-cheia',
  idRecusado: 'id-recusado',
  leituraInterrompida: 'leitura-interrompida',
  recusaDaLoja: 'recusa-da-loja',
  tentativasEsgotadas: 'tentativas-esgotadas',
  limiteDeChamadas: 'limite-de-chamadas',
  memoriaIlegivel: 'memoria-ilegivel',
  leitorAusente: 'leitor-ausente',
} as const;

/* -------------------------------------------------------------------------- */
/*                                 The cursor                                 */
/* -------------------------------------------------------------------------- */

/**
 * The run's cursor for a conta (module header): the stored one when it is THIS run's, else a new
 * one at bucket 0, nothing settled, `lote` at the bound.
 */
export function cursorDoRunPrecoLi(
  guardado: ReconcileContaPrecoLi | null,
  execucaoId: string,
  agoraMs: number,
): ReconcileContaPrecoLi {
  if (guardado !== null && guardado.execucaoId === execucaoId) return guardado;
  return { execucaoId, balde: 0, apos: null, lote: LOTE_MAXIMO_PRECO_LI, iniciadoEmMs: agoraMs };
}

/** Whether the cursor says the read is done (past the last bucket). */
export function leituraTerminadaPrecoLi(c: ReconcileContaPrecoLi): boolean {
  return c.balde >= BALDES_SNAPSHOT_ESTOQUE_LI;
}

/** The cursor of a FINISHED read: past the last bucket, nothing of it settled. */
export function cursorConcluidoPrecoLi(c: ReconcileContaPrecoLi): ReconcileContaPrecoLi {
  return { ...c, balde: BALDES_SNAPSHOT_ESTOQUE_LI, apos: null };
}

/* -------------------------------------------------------------------------- */
/*                                  The batch                                 */
/* -------------------------------------------------------------------------- */

/** One id a call asks for, with what its classification needs. */
export interface PerguntaPrecoLi {
  readonly idLi: string;
  readonly produtoId: string;
  readonly alvo: { readonly c: number; readonly q: number | null };
  /** The previous run's target (`ap`), or `null`. */
  readonly anterior: AlvoSnapshotPrecoLi | null;
}

/** The non-askable entries a batch passes, counted only when the cursor settles past them. */
export interface PassadosPrecoLi {
  /** Valid entries with no target at all (ids). */
  readonly semAlvo: readonly string[];
  /** Buckets of another run (bucket ids). */
  readonly baldesDeOutraExecucao: readonly string[];
}

/** What {@link proximoLotePrecoLi} found. */
export type LotePrecoLi =
  /** Buckets to load first: at most {@link JANELA_BALDES_LEITURA_PRECO_LI} consecutive ids. */
  | { readonly tipo: 'faltam-baldes'; readonly baldes: readonly string[] }
  /**
   * The ids to ask (at most `lote`, `[]` when nothing askable is left) and the non-askable entries
   * strictly after the cursor up to the LAST id asked — to the end when none is asked.
   */
  | {
      readonly tipo: 'lote';
      readonly perguntas: readonly PerguntaPrecoLi[];
      readonly passados: PassadosPrecoLi;
    };

/** A valid entry's target to send, or `null` (none, or held). */
function alvoDeEnvio(a: AlvoSnapshotPrecoLi | null | undefined): PerguntaPrecoLi['alvo'] | null {
  if (a == null || 'r' in a) return null;
  return { c: a.c, q: a.q };
}

/**
 * The next batch from `cursor` (module header, "The cursor and the batch"), over the buckets
 * `baldeDe` knows; a bucket it does not know asks for a load first. Pure.
 */
export function proximoLotePrecoLi(
  baldeDe: (id: string) => BaldeLeituraPrecoLi | undefined,
  cursor: ReconcileContaPrecoLi,
): LotePrecoLi {
  const perguntas: PerguntaPrecoLi[] = [];
  // Every non-askable entry walked; only those before the LAST id asked are this batch's — what
  // lies after it belongs to a later one (module header).
  const semAlvo: string[] = [];
  const outros: string[] = [];
  let ateSemAlvo = 0;
  let ateOutros = 0;
  const lote = (): LotePrecoLi => ({
    tipo: 'lote',
    perguntas,
    passados: {
      semAlvo: perguntas.length === 0 ? semAlvo : semAlvo.slice(0, ateSemAlvo),
      baldesDeOutraExecucao: perguntas.length === 0 ? outros : outros.slice(0, ateOutros),
    },
  });
  for (let b = cursor.balde; b < IDS_BALDES_SNAPSHOT_LI.length; b += 1) {
    const id = IDS_BALDES_SNAPSHOT_LI[b] ?? '';
    const balde = baldeDe(id);
    if (balde === undefined) {
      const janela: string[] = [];
      for (
        let k = b;
        k < IDS_BALDES_SNAPSHOT_LI.length && janela.length < JANELA_BALDES_LEITURA_PRECO_LI;
        k += 1
      ) {
        const proximo = IDS_BALDES_SNAPSHOT_LI[k] ?? '';
        if (baldeDe(proximo) !== undefined) break;
        janela.push(proximo);
      }
      return { tipo: 'faltam-baldes', baldes: janela };
    }
    if (!balde.desteRun) {
      outros.push(id);
      continue;
    }
    const apos = b === cursor.balde ? cursor.apos : null;
    const ids = [...balde.e.keys()]
      .filter((idLi) => apos === null || compararIdLi(idLi, apos) > 0)
      .sort(compararIdLi);
    for (const idLi of ids) {
      const entrada = balde.e.get(idLi);
      if (entrada?.f !== FLAG_ENTRADA_PRECO_LI.valido) continue;
      const alvo = alvoDeEnvio(entrada.a);
      if (alvo === null) {
        // A held entry (`{ r }`) is the parents unit's count; one with NO target is this read's.
        if (entrada.a == null) semAlvo.push(idLi);
        continue;
      }
      perguntas.push({ idLi, produtoId: entrada.p, alvo, anterior: entrada.ap ?? null });
      ateSemAlvo = semAlvo.length;
      ateOutros = outros.length;
      if (perguntas.length >= cursor.lote) return lote();
    }
  }
  return lote();
}

/* -------------------------------------------------------------------------- */
/*                          The classification of a call                      */
/* -------------------------------------------------------------------------- */

/** What one answered call decided ({@link classificarLotePrecoLi}). */
export interface ClassificacaoPrecoLi {
  /** In the order asked. */
  readonly candidatos: readonly CandidatoPrecoLi[];
  /** The memory rows of the ids it could not evaluate, copied unchanged, one per id. */
  readonly mantidos: readonly EnviadoPrecoLi[];
  /** Every counter it moves, by {@link CONTADOR_LEITURA_PRECO_LI} name (zeros omitted). */
  readonly contadores: ReadonlyMap<string, number>;
  /** The ERP produtos of the refused lowerings (the `nao-baixado` sample). */
  readonly naoBaixados: readonly string[];
  /** What the answer did not let it read, for the read's lines (ids and field paths only). */
  readonly anomalias: {
    readonly naoEncontrados: readonly string[];
    readonly semResposta: readonly string[];
    readonly ilegiveis: readonly { readonly idLi: string; readonly campos: readonly string[] }[];
    readonly repetidos: readonly string[];
    readonly naoPedidos: readonly string[];
    readonly semProduto: number;
    readonly naoEncontradosIlegiveis: number;
  };
}

/** A store price value read as centavos, an empty one as 0. Throws `RangeError` on an unreadable one. */
function centavosOuZero(v: ValorPrecoLi): number {
  if (v === 'vazio') return 0;
  if (v === 'ilegivel') {
    throw new RangeError('classificarLotePrecoLi: preço efetivo ilegível depois de decidido');
  }
  return v.centavos;
}

/** A short target as the store's own values, for a comparison that takes store-shaped values. */
function atualDoAlvo(a: { readonly c: number; readonly q: number | null }) {
  return {
    cheio: valorDosCentavosSnapshotLi(a.c),
    promocional: a.q === null ? null : valorDosCentavosSnapshotLi(a.q),
  };
}

/**
 * Classifies ONE answered call (module header's table): every asked id, in the order asked, by the
 * shared price rules. `permitirBaixar` is true only for the conta an operator's request may lower;
 * `memoria` is the conta's memory as read (read an unreadable one as empty). Pure. Throws
 * `RangeError` on a target that is not positive centavos (a bug: the snapshot's schema refuses one).
 */
export function classificarLotePrecoLi(args: {
  readonly perguntas: readonly PerguntaPrecoLi[];
  readonly resposta: LeituraSetPrecoLi;
  readonly forma: FormaPromoLimpaLi;
  readonly permitirBaixar: boolean;
  readonly memoria: ReadonlyMap<string, EnviadoPrecoLi>;
}): ClassificacaoPrecoLi {
  const { perguntas, resposta, forma, permitirBaixar, memoria } = args;
  const C = CONTADOR_LEITURA_PRECO_LI;
  const contadores = new Map<string, number>();
  const contar = (nome: string, n = 1): void => {
    if (n !== 0) contadores.set(nome, (contadores.get(nome) ?? 0) + n);
  };
  const resultados = new Map(resposta.resultados.map((r) => [r.id, r.resultado] as const));
  const candidatos: CandidatoPrecoLi[] = [];
  const mantidos = new Map<string, EnviadoPrecoLi>();
  const naoBaixados: string[] = [];
  const naoEncontrados: string[] = [];
  const semResposta: string[] = [];
  const ilegiveis: { idLi: string; campos: readonly string[] }[] = [];
  const repetidos: string[] = [];
  const manter = (idLi: string): void => {
    const linha = memoria.get(idLi);
    if (linha !== undefined && !mantidos.has(idLi)) mantidos.set(idLi, { ...linha });
  };

  contar(C.pedidos, perguntas.length);
  for (const pergunta of perguntas) {
    const { idLi } = pergunta;
    const resultado = resultados.get(idLi) ?? { tipo: 'sem-resposta' as const };
    switch (resultado.tipo) {
      case 'nao-encontrado':
        contar(C.naoEncontrados);
        naoEncontrados.push(idLi);
        manter(idLi);
        continue;
      case 'sem-resposta':
        contar(C.semResposta);
        semResposta.push(idLi);
        manter(idLi);
        continue;
      case 'ilegivel':
        contar(C.ilegiveis);
        ilegiveis.push({ idLi, campos: resultado.campos });
        manter(idLi);
        continue;
      case 'repetido':
        contar(C.repetidos);
        repetidos.push(idLi);
        manter(idLi);
        continue;
      case 'linha':
        break;
    }
    const envio = envioDoAlvoSnapshotLi(pergunta.alvo);
    if (envio === null) throw new RangeError('classificarLotePrecoLi: pergunta sem alvo de envio');
    const atual = { cheio: resultado.linha.cheio, promocional: resultado.linha.promocional };
    if (precoRefletidoLi({ alvo: envio, forma, atual })) {
      contar(C.avaliados);
      contar(C.refletidos);
      continue;
    }
    const decisao = decidirBaixaPrecoLi({ alvo: envio, atual });
    if (decisao.tipo === 'atual-ilegivel') {
      // Unevaluated: never in `avaliados`, its memory row kept.
      contar(C.atualIlegivel);
      manter(idLi);
      continue;
    }
    if (decisao.tipo === 'baixa' && !permitirBaixar) {
      contar(C.avaliados);
      contar(C.naoBaixados);
      naoBaixados.push(pergunta.produtoId);
      const anterior = alvoDeEnvio(pergunta.anterior);
      if (
        anterior !== null &&
        decidirBaixaPrecoLi({ alvo: envio, atual: atualDoAlvo(anterior) }).tipo === 'baixa'
      ) {
        contar(C.baixadosNoErp);
      }
      continue;
    }
    const doAlvo = atualDoAlvo(pergunta.alvo);
    const alvoEfetivo = centavosOuZero(efetivoPrecoLi(doAlvo.cheio, doAlvo.promocional));
    const lojaEfetivo = centavosOuZero(efetivoPrecoLi(atual.cheio, atual.promocional));
    contar(C.avaliados);
    contar(C.candidatos);
    candidatos.push({
      i: idLi,
      p: pergunta.produtoId,
      d: alvoEfetivo - lojaEfetivo,
      h: assinaturaEnvioPrecoLi(envio, atual),
    });
  }
  contar(C.naoPedidos, resposta.naoPedidos.length);
  contar(C.semProduto, resposta.semProduto.length);
  contar(C.naoEncontradosIlegiveis, resposta.naoEncontradosIlegiveis.length);
  // Never an id in both lists: a candidate's memory is the queue phase's to decide.
  for (const c of candidatos) mantidos.delete(c.i);
  return {
    candidatos,
    mantidos: [...mantidos.values()],
    contadores,
    naoBaixados,
    anomalias: {
      naoEncontrados,
      semResposta,
      ilegiveis,
      repetidos,
      naoPedidos: resposta.naoPedidos.map((n) => n.id),
      semProduto: resposta.semProduto.length,
      naoEncontradosIlegiveis: resposta.naoEncontradosIlegiveis.length,
    },
  };
}

/* -------------------------------------------------------------------------- */
/*                              The byte-capped lists                          */
/* -------------------------------------------------------------------------- */

/**
 * The candidates' ONE order (negative ⇒ `a` first): `d` DESCENDING (the most under-priced store row
 * first), then the store id ascending, numerically. The LAST in this order is the one the byte cap
 * drops first.
 */
export function ordemCandidatoPrecoLi(a: CandidatoPrecoLi, b: CandidatoPrecoLi): number {
  if (a.d !== b.d) return b.d - a.d;
  return compararIdLi(a.i, b.i);
}

/** What {@link ListaCandidatosPrecoLi.aplicar} did. */
export type AplicacaoListasPrecoLi =
  | { readonly tipo: 'aplicado'; readonly descartados: number }
  /** The kept rows alone do not fit: NOTHING of the call was applied. */
  | { readonly tipo: 'raiz-cheia'; readonly bytes: number; readonly limite: number };

/** The two store-read lists of one conta under their byte bound (module header). */
export class ListaCandidatosPrecoLi {
  private readonly candidatos = new Map<string, CandidatoPrecoLi>();
  private readonly mantidos = new Map<string, EnviadoPrecoLi>();
  private bytesCandidatos = 0;
  private bytesMantidos = 0;
  readonly limite: number;

  constructor(args: {
    readonly candidatos: readonly CandidatoPrecoLi[];
    readonly mantidos: readonly EnviadoPrecoLi[];
    readonly limite?: number;
  }) {
    this.limite = args.limite ?? LIMITE_BYTES_LISTAS_PRECO_LI;
    for (const m of args.mantidos) this.porMantido(m);
    for (const c of args.candidatos) this.porCandidato(c);
  }

  private porMantido(m: EnviadoPrecoLi): void {
    if (this.mantidos.has(m.i)) return;
    this.tirarCandidato(m.i);
    this.mantidos.set(m.i, m);
    this.bytesMantidos += bytesArmazenadosLi(m);
  }

  private tirarCandidato(i: string): void {
    const atual = this.candidatos.get(i);
    if (atual === undefined) return;
    this.candidatos.delete(i);
    this.bytesCandidatos -= bytesArmazenadosLi(atual);
  }

  private porCandidato(c: CandidatoPrecoLi): void {
    const mantido = this.mantidos.get(c.i);
    if (mantido !== undefined) {
      // The newest answer wins: an id is never in both lists.
      this.mantidos.delete(c.i);
      this.bytesMantidos -= bytesArmazenadosLi(mantido);
    }
    this.tirarCandidato(c.i);
    this.candidatos.set(c.i, c);
    this.bytesCandidatos += bytesArmazenadosLi(c);
  }

  /** Σ of every row's stored bytes, both lists. */
  bytes(): number {
    return this.bytesCandidatos + this.bytesMantidos;
  }

  /** Whether `i` is among the candidates. */
  temCandidato(i: string): boolean {
    return this.candidatos.has(i);
  }

  /**
   * Applies ONE call's rows against `base` — the root as stored with both lists empty, measured
   * for this call (module header, "The byte-capped lists"): the kept rows first, then the
   * candidates, the lowest-ordered dropped while over. `raiz-cheia` when the kept rows alone do not
   * fit: nothing applied.
   */
  aplicar(
    base: number,
    novos: {
      readonly mantidos: readonly EnviadoPrecoLi[];
      readonly candidatos: readonly CandidatoPrecoLi[];
    },
  ): AplicacaoListasPrecoLi {
    const vistos = new Set<string>();
    let bytesNovosMantidos = 0;
    for (const m of novos.mantidos) {
      if (this.mantidos.has(m.i) || vistos.has(m.i)) continue;
      vistos.add(m.i);
      bytesNovosMantidos += bytesArmazenadosLi(m);
    }
    const comMantidos = base + this.bytesMantidos + bytesNovosMantidos;
    if (comMantidos > this.limite) {
      return { tipo: 'raiz-cheia', bytes: comMantidos, limite: this.limite };
    }
    for (const m of novos.mantidos) this.porMantido(m);
    for (const c of novos.candidatos) this.porCandidato(c);
    let descartados = 0;
    if (base + this.bytes() > this.limite) {
      const ordem = [...this.candidatos.values()].sort(ordemCandidatoPrecoLi);
      while (base + this.bytes() > this.limite) {
        const ultimo = ordem.pop();
        if (ultimo === undefined) break;
        this.tirarCandidato(ultimo.i);
        descartados += 1;
      }
    }
    return { tipo: 'aplicado', descartados };
  }

  /** Both lists as stored: the candidates in their order, the kept rows as they came. */
  lista(): { candidatos: CandidatoPrecoLi[]; mantidos: EnviadoPrecoLi[] } {
    return {
      candidatos: [...this.candidatos.values()].sort(ordemCandidatoPrecoLi),
      mantidos: [...this.mantidos.values()],
    };
  }
}

/* -------------------------------------------------------------------------- */
/*                       The anomaly bound and the halving                    */
/* -------------------------------------------------------------------------- */

/**
 * The anomaly bound for a read that asked `pedidos` ids (module header): not-found plus unanswered
 * above it is suspicious; exactly at it passes.
 */
export function limiteLeituraSuspeitaPrecoLi(pedidos: number): number {
  return Math.max(
    MINIMO_LEITURA_SUSPEITA_PRECO_LI,
    Math.floor((pedidos * PERCENTUAL_LEITURA_SUSPEITA_PRECO_LI) / 100),
  );
}

/** The bucket index of a store id. Throws `RangeError` on a non-canonical id (a bug). */
function indiceDoBalde(idLi: string): number {
  const id = baldeSnapshotEstoqueLi(idLi);
  if (id === null) throw new RangeError('leitura de preços: id fora da forma canônica');
  return Number(id);
}

/** The cursor past `ultimo`, the last id an ANSWERED call asked: `lote` doubled, up to the bound. */
export function cursorAposRespostaLi(
  c: ReconcileContaPrecoLi,
  ultimo: PerguntaPrecoLi,
): ReconcileContaPrecoLi {
  return {
    ...c,
    balde: indiceDoBalde(ultimo.idLi),
    apos: ultimo.idLi,
    lote: Math.min(LOTE_MAXIMO_PRECO_LI, c.lote * 2),
  };
}

/** What a failing call's batch does next (module header, "A failing call: halving"). */
export type DecisaoFalhaDeLotePrecoLi =
  /** Ask the first half of the same ids: the cursor's position unchanged. */
  | { readonly tipo: 'metade'; readonly cursor: ReconcileContaPrecoLi }
  /** The lone id is skipped for the run: the cursor past it, `lote` at the bound. */
  | {
      readonly tipo: 'pular';
      readonly cursor: ReconcileContaPrecoLi;
      readonly pergunta: PerguntaPrecoLi;
    }
  /** A second lone id: the conta's read ends here, the id NOT settled. */
  | { readonly tipo: 'interromper'; readonly pergunta: PerguntaPrecoLi };

/**
 * The halving rule for a call of `perguntas` that failed for its batch, `puladosAntes` lone ids
 * already skipped in the run. Halved from the call's OWN size. Throws `TypeError` for an empty
 * call (a bug).
 */
export function decidirFalhaDeLotePrecoLi(args: {
  readonly cursor: ReconcileContaPrecoLi;
  readonly perguntas: readonly PerguntaPrecoLi[];
  readonly puladosAntes: number;
}): DecisaoFalhaDeLotePrecoLi {
  const { cursor, perguntas, puladosAntes } = args;
  const [unica] = perguntas;
  if (unica === undefined) throw new TypeError('leitura de preços: falha de um lote vazio');
  if (perguntas.length > 1) {
    return { tipo: 'metade', cursor: { ...cursor, lote: Math.floor(perguntas.length / 2) } };
  }
  if (puladosAntes >= 1) return { tipo: 'interromper', pergunta: unica };
  return {
    tipo: 'pular',
    cursor: {
      ...cursor,
      balde: indiceDoBalde(unica.idLi),
      apos: unica.idLi,
      lote: LOTE_MAXIMO_PRECO_LI,
    },
    pergunta: unica,
  };
}
