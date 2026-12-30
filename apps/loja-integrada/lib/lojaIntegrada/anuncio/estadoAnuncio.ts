/**
 * Every write to a listing document `anunciosLojaIntegrada/{contaId}:{produtoId}` (master plan step
 * 11). A listing dispatch's: the reservation before a store write, the checkpoint, the end stamp,
 * the fact merge and the stamp of an error on a step another dispatch named. A click's: the start of
 * a job, and the typed card alone.
 *
 * Root rule 7: tier 1, `update(patch, { lastUpdateTime })` on the version the writer last read or
 * wrote; tier 0, `create`, for a click's first document. No multi-document atomic read-and-write
 * here, so no inventory row.
 * The Admin SDK retries a commit with the same precondition, so a write that LANDED and lost only
 * its reply comes back as a 9: every write re-reads and counts it as written when the stored
 * document holds its patch (`guardaOPatchLi`). The checkpoint and the end stamp are judged on
 * their DECISION fields alone ({@link decisaoSemFatosLi}): another dispatch's fact merge may
 * rewrite a fact map they carried, and their decision fields are unique to the write (`despacho`,
 * its own ms `atualizadoEm`, and a `seq` or an `estado` no reservation writes).
 *
 * **Facts and decisions.** A FACT (`emEscrita`, `ocultos`, `intencao`, `descricaoNaLoja`, `fotos`)
 * says what the store holds or may hold, and lands for whoever holds the job: a dispatch that lost
 * the job still merges its facts. A DECISION (`seq`, `passo`, `estado`, the card) lands only for the
 * owner, and carries `despacho` and `atualizadoEm`; a pure fact merge carries neither, and nor does a
 * save of the card alone (`ficha`, `fichaEm`), which never replaces a card a run may still send
 * ({@link gravarFichaLi}). A map is written WHOLE (an ERP id may hold a dot, which a field path would
 * split), rebuilt from the stored raw map, and a `tirar` removes an entry only while it still holds
 * the value the step judged — an entry another dispatch rewrote meanwhile survives.
 *
 * Every stamp is in milliseconds.
 */
import type { Firestore, Timestamp } from 'firebase-admin/firestore';
import { anuncioLojaIntegradaCollection } from '@delfrance/data/admin/collections';
import {
  isAlreadyExists,
  isFailedPrecondition,
  isNotFound,
  isTransientGrpcError,
} from '@delfrance/data/admin/grpcErrors';
import {
  ACAO_ANUNCIO_LI,
  type AcaoAnuncioLi,
  type AnuncioLojaIntegrada,
  type CabecalhoAnuncioLi,
  type CodigoAnuncioLi,
  ESTADO_ANUNCIO_LI,
  type FichaAnuncioLi,
  MAX_VARIACOES_LI,
  type ParamsAnuncioLi,
  anuncioLojaIntegradaSchema,
  cabecalhoAnuncioLiSchema,
  idAnuncioLi,
  mensagemDoFimAnuncioLi,
} from '@delfrance/schemas';

import { deepEqual } from '../core/igualdadeJsonLi';
import { guardaOPatchLi } from '../importacao/job';

/** Soft pauses per run, an Enviar's per member: past it, the job ends `loja-nao-respondeu`. */
export const MAX_PAUSAS_ANUNCIO_LI = 10;

/** Attempts of one fact merge before it gives up and throws. */
const MAX_TENTATIVAS_FATOS_ANUNCIO_LI = 3;

/** Attempts of each write a click makes: the start, the `fila` stamp, an unlink's card and deletes. */
export const MAX_TENTATIVAS_INICIO_LI = 3;

/**
 * How long an `emEscrita` entry of another dispatch holds a step off: a write it reserved may still
 * be on its way to the store. At least the engine's last-write deadline plus one write deadline
 * (pinned in the functions' options test).
 */
export const PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS = 300_000;

/** The most notes a document keeps; the oldest go first. */
export const MAX_NOTAS_ANUNCIO_LI = 20;

/** A running job with no decision stamp for this long may be started again. */
export const PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS = 1_800_000;

/** A stored document as it came, unparsed. */
export type BrutoAnuncioLi = Readonly<Record<string, unknown>>;

export type NotaAnuncioLi = AnuncioLojaIntegrada['avisos'][number];
export type ProblemaAnuncioLi = AnuncioLojaIntegrada['problemas'][number];

/** The decision stamp a dispatch last read or wrote: a moved pair means another dispatch decided. */
export interface MarcaAnuncioLi {
  readonly despacho: unknown;
  readonly atualizadoEm: unknown;
}

/** Where this dispatch writes: the document version it chains on. Mutated only here. */
export interface PosseAnuncioLi {
  readonly contaId: string;
  readonly produtoId: string;
  readonly execucao: string;
  readonly seq: number;
  /** This dispatch's own id, once per dispatch. */
  readonly despacho: string;
  versao: Timestamp;
  /** The stored document at `versao`. */
  bruto: BrutoAnuncioLi;
  marca: MarcaAnuncioLi;
  /** The facts this dispatch's reservations landed. */
  readonly reservado: FatoAnuncioLi[];
}

export type LeituraAnuncioLi =
  | { readonly kind: 'ausente' }
  | {
      readonly kind: 'ilegivel';
      readonly bruto: BrutoAnuncioLi;
      readonly versao: Timestamp;
      /** What a start needs, when that much still reads. */
      readonly cabecalho: CabecalhoAnuncioLi | null;
      /** The stored card and its stamp, each read on its own; `null` when it does not read. */
      readonly ficha: FichaAnuncioLi | null;
      readonly fichaEm: number | null;
    }
  | {
      readonly kind: 'lido';
      readonly doc: AnuncioLojaIntegrada;
      readonly bruto: BrutoAnuncioLi;
      readonly versao: Timestamp;
    };

export type MapaDeFatosLi = 'emEscrita' | 'ocultos';
export type CampoDeFatoLi = 'intencao' | 'descricaoNaLoja' | 'fotos';

const CHAVES_DE_FATO_LI = {
  emEscrita: true,
  ocultos: true,
  intencao: true,
  descricaoNaLoja: true,
  fotos: true,
} as const satisfies Record<MapaDeFatosLi | CampoDeFatoLi, true>;

/** A decision patch without its fact keys: what tells one decision write from every other. */
export function decisaoSemFatosLi(
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(patch).filter(([chave]) => !Object.hasOwn(CHAVES_DE_FATO_LI, chave)),
  );
}

/**
 * A fact: lands for whoever holds the job. `tirar` carries the value the step judged. A field's
 * `antes` makes its `por` a compare-and-set: it lands only while the stored value (absent read as
 * `null`) equals `antes`, so a late writer never replaces a newer value of the whole field.
 */
export type FatoAnuncioLi =
  | { readonly mapa: MapaDeFatosLi; readonly produtoId: string; readonly por: unknown }
  | { readonly mapa: MapaDeFatosLi; readonly produtoId: string; readonly tirar: unknown }
  | { readonly campo: CampoDeFatoLi; readonly por: unknown; readonly antes?: unknown }
  | { readonly campo: CampoDeFatoLi; readonly tirar: unknown };

/** A job's error end: a code and the params its sentence takes. */
export type ErroDoFimLi = {
  [C in CodigoAnuncioLi]: { readonly codigo: C; readonly params: ParamsAnuncioLi[C] };
}[CodigoAnuncioLi];

export type FimAnuncioLi = {
  readonly fatos: readonly FatoAnuncioLi[];
  readonly notas: readonly NotaAnuncioLi[];
  /**
   * Set only by an end that says so: a Pausar's, a Reativar's, and an Enviar's that showed the main
   * product, whatever that end is. Absent, the stored one stays.
   */
  readonly pausado?: boolean;
} & (
  | { readonly estado: typeof ESTADO_ANUNCIO_LI.concluido }
  | { readonly estado: typeof ESTADO_ANUNCIO_LI.simulado }
  | ({
      readonly estado: typeof ESTADO_ANUNCIO_LI.erro;
      readonly problemas: readonly ProblemaAnuncioLi[];
    } & ErroDoFimLi)
);

/** A reservation that lost: `pausa` (same run and step) sends nothing and waits; `parar` stops. */
export class LiReservaPerdidaError extends Error {
  constructor(readonly veredito: 'pausa' | 'parar') {
    super(`anuncio: reserva perdida (${veredito})`);
    this.name = 'LiReservaPerdidaError';
  }
}

/** Another dispatch decided on this step meanwhile: the queue retries the task. */
export class LiAnuncioConcorrenteError extends Error {
  constructor(motivo: string) {
    super(`anuncio: outro despacho escreveu no anúncio (${motivo})`);
    this.name = 'LiAnuncioConcorrenteError';
  }
}

function proprio(obj: BrutoAnuncioLi, chave: string): unknown {
  return Object.hasOwn(obj, chave) ? Reflect.get(obj, chave) : undefined;
}

function ehMapa(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function refAnuncioLi(db: Firestore, contaId: string, produtoId: string) {
  return anuncioLojaIntegradaCollection.docRef(db, {}, idAnuncioLi(contaId, produtoId));
}

/** The listing document, raw and parsed. One whose stored key is not its id's never reads `lido`. */
export async function lerAnuncioLi(
  db: Firestore,
  contaId: string,
  produtoId: string,
): Promise<LeituraAnuncioLi> {
  const snap = await refAnuncioLi(db, contaId, produtoId).get();
  if (!snap.exists) return { kind: 'ausente' };
  const versao = snap.updateTime;
  if (versao === undefined) throw new TypeError('anuncio: documento sem updateTime');
  const bruto: BrutoAnuncioLi = snap.data() ?? {};
  const daChave = (d: { contaId: string; produtoId: string }) =>
    d.contaId === contaId && d.produtoId === produtoId;
  const lido = anuncioLojaIntegradaSchema.safeParse(bruto);
  if (lido.success && daChave(lido.data)) return { kind: 'lido', doc: lido.data, bruto, versao };
  const cabecalho = cabecalhoAnuncioLiSchema.safeParse(bruto);
  const ficha = anuncioLojaIntegradaSchema.shape.ficha.safeParse(proprio(bruto, 'ficha'));
  const fichaEm = anuncioLojaIntegradaSchema.shape.fichaEm.safeParse(proprio(bruto, 'fichaEm'));
  return {
    kind: 'ilegivel',
    bruto,
    versao,
    cabecalho: cabecalho.success && daChave(cabecalho.data) ? cabecalho.data : null,
    ficha: ficha.success ? ficha.data : null,
    fichaEm: fichaEm.success ? fichaEm.data : null,
  };
}

/** What a start decides on: `null` with no document, `'ilegivel'` when not even its header reads. */
export function cabecalhoDoInicioLi(l: LeituraAnuncioLi) {
  if (l.kind === 'ausente') return null;
  return (l.kind === 'lido' ? l.doc : l.cabecalho) ?? 'ilegivel';
}

/** The stored card and its stamp as the listing read shows them; `null` when absent or unreadable. */
export function fichaGuardadaLi(l: LeituraAnuncioLi): {
  readonly guardada: FichaAnuncioLi | null;
  readonly guardadaEm: number | null;
} {
  if (l.kind === 'lido') return { guardada: l.doc.ficha, guardadaEm: l.doc.fichaEm };
  if (l.kind === 'ilegivel') return { guardada: l.ficha, guardadaEm: l.fichaEm };
  return { guardada: null, guardadaEm: null };
}

/** The stored decision stamp. */
export function marcaDoBrutoLi(bruto: BrutoAnuncioLi): MarcaAnuncioLi {
  return { despacho: proprio(bruto, 'despacho'), atualizadoEm: proprio(bruto, 'atualizadoEm') };
}

/** The stored document still runs this run at this `seq`, judged on its raw fields. */
export function mesmoPassoEmExecucaoLi(
  bruto: BrutoAnuncioLi,
  alvo: { readonly execucao: string; readonly seq: number },
): boolean {
  return (
    proprio(bruto, 'execucao') === alvo.execucao &&
    proprio(bruto, 'seq') === alvo.seq &&
    proprio(bruto, 'estado') === ESTADO_ANUNCIO_LI.executando
  );
}

/**
 * Pure: the WHOLE top-level fields the facts change, from the stored raw document (later facts see
 * earlier ones). A `tirar` that no longer matches leaves its field untouched, and so does a field's
 * `por` whose `antes` no longer matches.
 */
export function materializarFatosLi(
  bruto: BrutoAnuncioLi,
  fatos: readonly FatoAnuncioLi[],
): Record<string, unknown> {
  const saida: Record<string, unknown> = {};
  const atual = (chave: string): unknown =>
    Object.hasOwn(saida, chave) ? saida[chave] : proprio(bruto, chave);
  for (const fato of fatos) {
    if ('mapa' in fato) {
      const guardado = atual(fato.mapa);
      const mapa: Record<string, unknown> = ehMapa(guardado) ? { ...guardado } : {};
      if ('por' in fato) {
        mapa[fato.produtoId] = fato.por;
      } else {
        if (!Object.hasOwn(mapa, fato.produtoId)) continue;
        if (!deepEqual(mapa[fato.produtoId], fato.tirar)) continue;
        delete mapa[fato.produtoId];
      }
      saida[fato.mapa] = mapa;
    } else if ('por' in fato) {
      if (Object.hasOwn(fato, 'antes') && !deepEqual(atual(fato.campo) ?? null, fato.antes)) {
        continue;
      }
      saida[fato.campo] = fato.por;
    } else if (deepEqual(atual(fato.campo), fato.tirar)) {
      saida[fato.campo] = null;
    }
  }
  return saida;
}

/** Per (`codigo`, `caso`): the newer sentence, the items of both, each once. The oldest go past 20. */
export function mesclarNotasLi(
  guardadas: readonly NotaAnuncioLi[],
  novas: readonly NotaAnuncioLi[],
): NotaAnuncioLi[] {
  const saida = guardadas.map((n) => ({ ...n, itens: [...n.itens] }));
  for (const nova of novas) {
    const i = saida.findIndex((n) => n.codigo === nova.codigo && n.caso === nova.caso);
    const anteriores = i === -1 ? [] : (saida[i]?.itens ?? []);
    const nota = { ...nova, itens: [...new Set([...anteriores, ...nova.itens])] };
    if (i === -1) saida.push(nota);
    else saida[i] = nota;
  }
  return saida.slice(-MAX_NOTAS_ANUNCIO_LI);
}

/** The sentence of an error end of `acao`'s job: the card's and the aviso's. */
export function mensagemDoErroLi<C extends CodigoAnuncioLi>(
  acao: AcaoAnuncioLi,
  e: { readonly codigo: C; readonly params: ParamsAnuncioLi[C] },
): string {
  return mensagemDoFimAnuncioLi(acao, e.codigo, e.params);
}

/** A status job over an open Enviar error keeps the card's error. */
function preservaCartaoDoEnviarLi(bruto: BrutoAnuncioLi): boolean {
  const codigo = proprio(bruto, 'codigo');
  return (
    proprio(bruto, 'codigoDe') === ACAO_ANUNCIO_LI.enviar && codigo !== null && codigo !== undefined
  );
}

/** The stored problems and `novos`, one per member and code, at most the schema's count. */
export function juntarProblemasLi(
  guardados: readonly ProblemaAnuncioLi[],
  novos: readonly ProblemaAnuncioLi[],
): ProblemaAnuncioLi[] {
  const saida = [...guardados];
  for (const p of novos) {
    if (!saida.some((g) => g.produtoId === p.produtoId && g.codigo === p.codigo)) saida.push(p);
  }
  return saida.slice(0, MAX_VARIACOES_LI + 1);
}

/**
 * An error end's list: an Enviar's keeps the problems its run recorded (its start cleared the list),
 * unless they do not read; a status job's is its own.
 */
function problemasDoFimLi(
  bruto: BrutoAnuncioLi,
  acao: AcaoAnuncioLi,
  novos: readonly ProblemaAnuncioLi[],
): ProblemaAnuncioLi[] {
  const proprios = novos.slice(0, MAX_VARIACOES_LI + 1);
  if (acao !== ACAO_ANUNCIO_LI.enviar) return proprios;
  const guardados = anuncioLojaIntegradaSchema.shape.problemas.safeParse(
    proprio(bruto, 'problemas'),
  );
  return guardados.success ? juntarProblemasLi(guardados.data, novos) : proprios;
}

/**
 * Pure: the DECISION fields an end stamps. A status job over an open Enviar error keeps the
 * card's error and adds its own failure as a note; its notes carry `caso: acao`. An Enviar's error
 * end keeps the problems already recorded. `seq` is never bumped, `passo` kept, `progresso`
 * cleared. A stored `avisos` that does not read is left as it is.
 */
export function decisoesDoFimLi(
  bruto: BrutoAnuncioLi,
  acao: AcaoAnuncioLi,
  fim: FimAnuncioLi,
): Record<string, unknown> {
  const status = acao !== ACAO_ANUNCIO_LI.enviar;
  const preservar = status && preservaCartaoDoEnviarLi(bruto);
  const patch: Record<string, unknown> = { estado: fim.estado, progresso: null };
  if (fim.pausado !== undefined) patch.pausado = fim.pausado;
  const notas: NotaAnuncioLi[] = [...fim.notas];
  if (fim.estado === ESTADO_ANUNCIO_LI.erro) {
    const mensagem = mensagemDoErroLi(acao, fim);
    if (preservar) {
      notas.push({ codigo: fim.codigo, caso: acao, mensagem, itens: [] });
    } else {
      patch.codigo = fim.codigo;
      patch.codigoDe = acao;
      patch.mensagem = mensagem;
      patch.problemas = problemasDoFimLi(bruto, acao, fim.problemas);
    }
  } else if (!preservar) {
    patch.codigo = null;
    patch.codigoDe = null;
    patch.mensagem = null;
    patch.problemas = [];
  }
  if (notas.length > 0) {
    const avisos = mesclarNotasDoBrutoLi(
      bruto,
      status ? notas.map((n) => ({ ...n, caso: acao })) : notas,
    );
    if (avisos !== null) patch.avisos = avisos;
  }
  return patch;
}

/** The stored notes merged with `novas`; `null` when the stored ones do not read. */
export function mesclarNotasDoBrutoLi(
  bruto: BrutoAnuncioLi,
  novas: readonly NotaAnuncioLi[],
): NotaAnuncioLi[] | null {
  const guardadas = anuncioLojaIntegradaSchema.shape.avisos.safeParse(proprio(bruto, 'avisos'));
  return guardadas.success ? mesclarNotasLi(guardadas.data, novas) : null;
}

type DesfechoAtualizacaoLi =
  | { readonly kind: 'gravado'; readonly versao: Timestamp }
  | { readonly kind: 'perdido' };

/** One guarded update. A 9 or a 5 is a loss for the caller to judge on a fresh read. */
async function atualizarGuardadoLi(
  db: Firestore,
  alvo: { readonly contaId: string; readonly produtoId: string },
  versao: Timestamp,
  patch: Record<string, unknown>,
): Promise<DesfechoAtualizacaoLi> {
  try {
    const { writeTime } = await refAnuncioLi(db, alvo.contaId, alvo.produtoId).update(patch, {
      lastUpdateTime: versao,
    });
    return { kind: 'gravado', versao: writeTime };
  } catch (err) {
    if (!isFailedPrecondition(err) && !isNotFound(err)) throw err;
    return { kind: 'perdido' };
  }
}

function parsePatch(patch: Record<string, unknown>): Record<string, unknown> {
  return anuncioLojaIntegradaCollection.parseMerge(patch);
}

function avancar(posse: PosseAnuncioLi, versao: Timestamp, bruto: BrutoAnuncioLi): void {
  posse.versao = versao;
  posse.bruto = bruto;
  posse.marca = marcaDoBrutoLi(bruto);
}

export interface RelogioAnuncioLi {
  /** Now, in ms: each decision patch's own stamp. */
  readonly agoraMs: () => number;
}

/**
 * The reservation, right before a store write is sent: the facts (the fingerprint) and the
 * decision stamp, on `posse.versao`. Lost to the same run and step ⇒
 * `LiReservaPerdidaError('pausa')`, the posse moved to the fresh version; lost to anything else (a
 * takeover, a deleted document) ⇒ `('parar')`. Either way NOTHING is sent. A compare-and-set fact
 * that cannot land on the posse's read is a loss to the same step (`'pausa'`, nothing written): the
 * step re-reads and decides again.
 */
export async function reservarLi(
  db: Firestore,
  posse: PosseAnuncioLi,
  fatos: readonly FatoAnuncioLi[],
  relogio: RelogioAnuncioLi,
): Promise<void> {
  const materializado = materializarFatosLi(posse.bruto, fatos);
  for (const f of fatos) {
    if ('mapa' in f || !('por' in f) || !Object.hasOwn(f, 'antes')) continue;
    const pousa = Object.hasOwn(materializado, f.campo)
      ? deepEqual(materializado[f.campo], f.por)
      : deepEqual(proprio(posse.bruto, f.campo) ?? null, f.por);
    if (!pousa) throw new LiReservaPerdidaError('pausa');
  }
  const patch = parsePatch({
    ...materializado,
    despacho: posse.despacho,
    atualizadoEm: relogio.agoraMs(),
  });
  const r = await atualizarGuardadoLi(db, posse, posse.versao, patch);
  if (r.kind === 'gravado') {
    avancar(posse, r.versao, { ...posse.bruto, ...patch });
    posse.reservado.push(...fatos.filter((f) => 'por' in f));
    return;
  }
  const leitura = await lerAnuncioLi(db, posse.contaId, posse.produtoId);
  if (leitura.kind === 'ausente') throw new LiReservaPerdidaError('parar');
  if (guardaOPatchLi(leitura.bruto, patch)) {
    avancar(posse, leitura.versao, leitura.bruto);
    posse.reservado.push(...fatos.filter((f) => 'por' in f));
    return;
  }
  if (!mesmoPassoEmExecucaoLi(leitura.bruto, posse)) throw new LiReservaPerdidaError('parar');
  avancar(posse, leitura.versao, leitura.bruto);
  throw new LiReservaPerdidaError('pausa');
}

/** What a decision write found. `seq-seguinte`: another dispatch of this task finished the step. */
type DesfechoDecisaoLi = 'gravado' | 'seq-seguinte' | 'parado';

export interface DecisaoAnuncioLi {
  readonly fatos: readonly FatoAnuncioLi[];
  /** Pure: the decision fields, from the stored raw document they are written over. */
  readonly montar: (bruto: BrutoAnuncioLi) => Record<string, unknown>;
}

async function escreverDecisaoLi(
  db: Firestore,
  posse: PosseAnuncioLi,
  d: DecisaoAnuncioLi,
  relogio: RelogioAnuncioLi,
  aoMontar: (patch: Record<string, unknown>) => void,
): Promise<DesfechoDecisaoLi> {
  let tentouDeNovo = false;
  for (;;) {
    const patch = parsePatch({
      ...materializarFatosLi(posse.bruto, d.fatos),
      ...d.montar(posse.bruto),
      despacho: posse.despacho,
      atualizadoEm: relogio.agoraMs(),
    });
    aoMontar(patch);
    const r = await atualizarGuardadoLi(db, posse, posse.versao, patch);
    if (r.kind === 'gravado') {
      avancar(posse, r.versao, { ...posse.bruto, ...patch });
      return 'gravado';
    }
    const leitura = await lerAnuncioLi(db, posse.contaId, posse.produtoId);
    if (leitura.kind === 'ausente') return 'parado';
    if (guardaOPatchLi(leitura.bruto, decisaoSemFatosLi(patch))) {
      avancar(posse, leitura.versao, leitura.bruto);
      return 'gravado';
    }
    if (mesmoPassoEmExecucaoLi(leitura.bruto, { execucao: posse.execucao, seq: posse.seq + 1 })) {
      await mesclarFatosLi(db, posse.contaId, posse.produtoId, d.fatos);
      return 'seq-seguinte';
    }
    if (mesmoPassoEmExecucaoLi(leitura.bruto, posse)) {
      // Only facts moved (the decision stamp is still the one we chain on): once more, re-derived.
      if (!tentouDeNovo && deepEqual(marcaDoBrutoLi(leitura.bruto), posse.marca)) {
        tentouDeNovo = true;
        avancar(posse, leitura.versao, leitura.bruto);
        continue;
      }
      throw new LiAnuncioConcorrenteError('mesmo passo');
    }
    await mesclarFatosLi(db, posse.contaId, posse.produtoId, d.fatos);
    return 'parado';
  }
}

export type DesfechoCheckpointLi = 'gravado' | 'sucessor-de-outro' | 'parado';

/**
 * The checkpoint: the step's facts and decisions; `montar` must bump `seq` and name the next
 * `passo`. Lost: our own landed write ⇒ `gravado`; the next `seq` already stored ⇒ facts merged,
 * `sucessor-de-outro`; only facts moved ⇒ once more on the fresh version; anything else ⇒ facts
 * merged, `parado`. `aoMontar` sees each patch tried (the last attempt's ownership proof).
 */
export async function checkpointLi(
  db: Firestore,
  posse: PosseAnuncioLi,
  d: DecisaoAnuncioLi,
  relogio: RelogioAnuncioLi,
  aoMontar: (patch: Record<string, unknown>) => void = () => undefined,
): Promise<DesfechoCheckpointLi> {
  const r = await escreverDecisaoLi(db, posse, d, relogio, aoMontar);
  return r === 'seq-seguinte' ? 'sucessor-de-outro' : r;
}

/** The end stamp, as the checkpoint but nothing follows; not ours ⇒ facts merged, `parado`. */
export async function encerrarLi(
  db: Firestore,
  posse: PosseAnuncioLi,
  d: DecisaoAnuncioLi,
  relogio: RelogioAnuncioLi,
): Promise<'gravado' | 'parado'> {
  const r = await escreverDecisaoLi(db, posse, d, relogio, () => undefined);
  return r === 'gravado' ? 'gravado' : 'parado';
}

/**
 * The fact merge: facts only, on the writer's own fresh read, at most
 * {@link MAX_TENTATIVAS_FATOS_ANUNCIO_LI} writes. Nothing to change (or our own landed write) ⇒
 * no write.
 */
export async function mesclarFatosLi(
  db: Firestore,
  contaId: string,
  produtoId: string,
  fatos: readonly FatoAnuncioLi[],
): Promise<void> {
  if (fatos.length === 0) return;
  for (let tentativa = 0; ; tentativa++) {
    const leitura = await lerAnuncioLi(db, contaId, produtoId);
    if (leitura.kind === 'ausente') return;
    const patch = parsePatch(materializarFatosLi(leitura.bruto, fatos));
    if (Object.keys(patch).length === 0 || guardaOPatchLi(leitura.bruto, patch)) return;
    if (tentativa >= MAX_TENTATIVAS_FATOS_ANUNCIO_LI) {
      throw new LiAnuncioConcorrenteError('fatos');
    }
    const r = await atualizarGuardadoLi(db, { contaId, produtoId }, leitura.versao, patch);
    if (r.kind === 'gravado') return;
  }
}

/**
 * The error stamps (the queue's and the last attempt's): one stamp on the version of the read
 * that judged it, never re-applied. Lost ⇒ ours only when the stored document holds it.
 */
export async function carimbarLi(
  db: Firestore,
  alvo: { readonly contaId: string; readonly produtoId: string; readonly versao: Timestamp },
  cru: Record<string, unknown>,
): Promise<'gravado' | 'parado'> {
  const patch = parsePatch(cru);
  const r = await atualizarGuardadoLi(db, alvo, alvo.versao, patch);
  if (r.kind === 'gravado') return 'gravado';
  const leitura = await lerAnuncioLi(db, alvo.contaId, alvo.produtoId);
  return leitura.kind !== 'ausente' && guardaOPatchLi(leitura.bruto, patch) ? 'gravado' : 'parado';
}

/**
 * A job still runs: `executando`, and its last decision stamp younger than
 * {@link PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS} (a running job with no stamp runs). Pure.
 */
export function emAndamentoAnuncioLi(
  h: Pick<CabecalhoAnuncioLi, 'estado' | 'atualizadoEm'>,
  agoraMs: number,
): boolean {
  return (
    h.estado === ESTADO_ANUNCIO_LI.executando &&
    (h.atualizadoEm === null || agoraMs - h.atualizadoEm < PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS)
  );
}

/** A job's start: a Pausar's or a Reativar's, or an Enviar's with its card and the click's choices. */
export type InicioDeAnuncioLi =
  | {
      readonly acao: typeof ACAO_ANUNCIO_LI.pausar | typeof ACAO_ANUNCIO_LI.reativar;
      readonly execucao: string;
      readonly agoraMs: number;
    }
  | {
      readonly acao: typeof ACAO_ANUNCIO_LI.enviar;
      readonly execucao: string;
      readonly agoraMs: number;
      readonly ficha: FichaAnuncioLi;
      readonly fichaEm: number;
      readonly opcoes: AnuncioLojaIntegrada['opcoes'];
      readonly ausenciaConfirmada: string | null;
    };

/** A Pausar's or a Reativar's start. */
export type InicioDeStatusLi = Exclude<InicioDeAnuncioLi, { acao: typeof ACAO_ANUNCIO_LI.enviar }>;

/**
 * Pure: the DECISION fields a start writes; every fact stays as stored. A status start over an open
 * Enviar error keeps the card and drops only the status notes; any other start clears the card. An
 * Enviar start also writes its card, that card's stamp as the last one an Enviar took, its two
 * choices and the absence the operator confirmed.
 */
function decisoesDoInicioLi(
  bruto: BrutoAnuncioLi | null,
  inicio: InicioDeAnuncioLi,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {
    acao: inicio.acao,
    estado: ESTADO_ANUNCIO_LI.executando,
    execucao: inicio.execucao,
    seq: 0,
    pausas: 0,
    passo: null,
    despacho: null,
    membros: [],
    gate: null,
    orfaos: null,
    cadastro: null,
    ausenciaConfirmada: null,
    progresso: null,
    iniciadoEm: inicio.agoraMs,
    atualizadoEm: inicio.agoraMs,
  };
  const cartaoLimpo = { codigo: null, codigoDe: null, mensagem: null, problemas: [], avisos: [] };
  if (inicio.acao === ACAO_ANUNCIO_LI.enviar) {
    return {
      ...patch,
      ficha: inicio.ficha,
      fichaEm: inicio.fichaEm,
      fichaEnviadaEm: inicio.fichaEm,
      opcoes: inicio.opcoes,
      ausenciaConfirmada: inicio.ausenciaConfirmada,
      ...cartaoLimpo,
    };
  }
  if (bruto === null || !preservaCartaoDoEnviarLi(bruto)) return { ...patch, ...cartaoLimpo };
  const guardadas = anuncioLojaIntegradaSchema.shape.avisos.safeParse(proprio(bruto, 'avisos'));
  if (!guardadas.success) return patch;
  const doEnviar = guardadas.data.filter(
    (n) => n.caso !== ACAO_ANUNCIO_LI.pausar && n.caso !== ACAO_ANUNCIO_LI.reativar,
  );
  return { ...patch, avisos: doEnviar };
}

export type InicioGravadoLi =
  | { readonly kind: 'gravado'; readonly versao: Timestamp; readonly bruto: BrutoAnuncioLi }
  /** Another writer won: the fresh read, for the caller to decide again. */
  | { readonly kind: 'perdido'; readonly leitura: LeituraAnuncioLi };

/**
 * What a click writes: `montar` gives the fields, over the stored document or over none. Absent ⇒
 * tier 0 `create` of the whole document; stored ⇒ tier 1 on the read's version, an unreadable
 * document included (what `montar` leaves out stays). Lost ⇒ ours only when the fresh document holds
 * our fields (a lost reply; a fact merge landing meanwhile does not count against it), otherwise
 * `perdido` with that read. A transient gRPC failure of the write may hide one that landed: judged
 * by the same read, and rethrown when the document does not hold ours.
 */
async function gravarCliqueLi(
  db: Firestore,
  alvo: { readonly contaId: string; readonly produtoId: string },
  leitura: LeituraAnuncioLi,
  montar: (bruto: BrutoAnuncioLi | null) => Record<string, unknown>,
): Promise<InicioGravadoLi> {
  let decisoes: Record<string, unknown>;
  let passageira: { readonly err: unknown } | null = null;
  if (leitura.kind === 'ausente') {
    const doc = anuncioLojaIntegradaSchema.parse({
      contaId: alvo.contaId,
      produtoId: alvo.produtoId,
      ...montar(null),
    });
    try {
      const { writeTime } = await refAnuncioLi(db, alvo.contaId, alvo.produtoId).create(doc);
      return { kind: 'gravado', versao: writeTime, bruto: doc };
    } catch (err) {
      if (isTransientGrpcError(err)) passageira = { err };
      else if (!isAlreadyExists(err)) throw err;
    }
    decisoes = decisaoSemFatosLi(doc);
  } else {
    const patch = parsePatch(montar(leitura.bruto));
    let r: DesfechoAtualizacaoLi;
    try {
      r = await atualizarGuardadoLi(db, alvo, leitura.versao, patch);
    } catch (err) {
      if (!isTransientGrpcError(err)) throw err;
      passageira = { err };
      r = { kind: 'perdido' };
    }
    if (r.kind === 'gravado') {
      return { kind: 'gravado', versao: r.versao, bruto: { ...leitura.bruto, ...patch } };
    }
    decisoes = decisaoSemFatosLi(patch);
  }
  const fresca = await lerAnuncioLi(db, alvo.contaId, alvo.produtoId);
  if (fresca.kind !== 'ausente' && guardaOPatchLi(fresca.bruto, decisoes)) {
    return { kind: 'gravado', versao: fresca.versao, bruto: fresca.bruto };
  }
  if (passageira !== null) throw passageira.err;
  return { kind: 'perdido', leitura: fresca };
}

/** The start of a job: its decisions are reset, the facts stay as stored. */
export async function gravarInicioAnuncioLi(
  db: Firestore,
  alvo: { readonly contaId: string; readonly produtoId: string },
  leitura: LeituraAnuncioLi,
  inicio: InicioDeAnuncioLi,
): Promise<InicioGravadoLi> {
  return gravarCliqueLi(db, alvo, leitura, (bruto) => decisoesDoInicioLi(bruto, inicio));
}

/**
 * Saves a card alone, for a click that starts nothing: neither a job field nor the decision stamp
 * moves. With no document yet, a new one that never ran. `fichaEm` `null`: a card nobody saved, kept
 * by an unlink from the links it deletes.
 *
 * An `executando` run may resume, however late, and an Enviar's would send this card. The caller
 * judges that on this very read: a refused click saves nothing there, and an unlink only where no
 * card reads, which an Enviar's start never leaves.
 */
export async function gravarFichaLi(
  db: Firestore,
  alvo: { readonly contaId: string; readonly produtoId: string },
  leitura: LeituraAnuncioLi,
  cartao: { readonly ficha: FichaAnuncioLi; readonly fichaEm: number | null },
): Promise<InicioGravadoLi> {
  return gravarCliqueLi(db, alvo, leitura, (bruto) =>
    bruto === null
      ? { acao: ACAO_ANUNCIO_LI.enviar, estado: ESTADO_ANUNCIO_LI.rascunho, ...cartao }
      : { ...cartao },
  );
}
