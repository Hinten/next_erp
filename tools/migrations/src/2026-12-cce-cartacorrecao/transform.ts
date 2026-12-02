/**
 * The decision of the legacy CC-e import, isolated from Firestore (#1681).
 *
 * The Flutter app stored every Carta de Correção at
 * `pedidos/{p}/nfev4/{n}/cce/{id}`, with the operator's text in `justificativa`
 * and NO stored `nSeqEvento` / `nProt` — both live only inside the two XML
 * strings it kept. The port created `…/nfev4/{n}/cartacorrecao` instead, and
 * nothing reads `cce`. Without this pass every legacy CC-e is invisible after
 * the cutover, and the next CC-e on such an NF-e is rejected by SEFAZ.
 *
 * ⚠️ **What the new app derives from these records.** The next sequence is
 * the highest one any record may hold at SEFAZ, plus one —
 * `proximaSequenciaCce` over `ocupaSequencia` (`@delfrance/schemas`, #1676),
 * which read a record's `estado`, `cStat`, `nProt` and `envios`. So those
 * fields are not cosmetic: a record must say "SEFAZ may hold my number"
 * exactly when it may, or the next send lands on a held number (cStat 573).
 * This pass uses the SAME functions, so the role it reports for a record and
 * the audit's next sequence are what the app will compute. And
 * `aguardandoVinculo` is never written: the sweep picks up every such record
 * and RE-SENDS it to SEFAZ (`runProcessarPendentes.ts`).
 *
 * The registration outcome is read from the XML, never from the legacy
 * `estado` — Flutter stored a 136 (registered, not yet linked) as `error`.
 * The legacy `estado` only raises warnings, and weighs a refused document.
 */
import { NFeXmlError, parse, TP_EVENTO_CCE } from '@delfrance/integrations-nfe';
import {
  cartaCorrecaoSchema,
  ESTADO_ENVI_NFE_MSG,
  NSEQ_EVENTO_CCE_MAX,
  ocupaSequencia,
  proximaSequenciaCce,
  type CartaCorrecao,
} from '@delfrance/schemas';

/** The legacy subcollection, and the one the port reads. */
export const COLECAO_LEGADA = 'cce';
export const COLECAO_NOVA = 'cartacorrecao';

/** SEFAZ answers that REGISTER the event — written `concluido`. */
const CSTAT_REGISTRADO = new Set(['135', '136']);

/* -------------------------------------------------------------------------- */
/*                                    Path                                    */
/* -------------------------------------------------------------------------- */

export type Caminho =
  | {
      readonly dentro: true;
      /** `pedidos/{p}/nfev4/{n}` — the NF-e the CC-e belongs to. */
      readonly nfe: string;
      /** `pedidos/{p}/nfev4/{n}/cartacorrecao/{id}` — same doc id as the source. */
      readonly destino: string;
    }
  | { readonly dentro: false };

/**
 * A collection-group walk returns EVERY `cce` collection in the database, at
 * any depth. Only the exact Flutter shape is in scope; anything else is
 * counted and never written.
 */
export function classificarCaminho(path: string): Caminho {
  const seg = path.split('/');
  if (seg.length !== 6 || seg.some((s) => s === '')) return { dentro: false };
  if (seg[0] !== 'pedidos' || seg[2] !== 'nfev4' || seg[4] !== COLECAO_LEGADA) {
    return { dentro: false };
  }
  const nfe = seg.slice(0, 4).join('/');
  return { dentro: true, nfe, destino: `${nfe}/${COLECAO_NOVA}/${seg[5]}` };
}

/* -------------------------------------------------------------------------- */
/*                                  XML reads                                 */
/* -------------------------------------------------------------------------- */

// Only the fields this pass reads. The generated `TEnvEvento` / `TRetEnvEvento`
// types are not exported by the package, and they call fields "required" that
// the parser returns as `undefined` when the element is absent — so every
// field here is optional and checked.
interface InfEventoEnviado {
  tpAmb?: string;
  chNFe?: string;
  tpEvento?: string;
  nSeqEvento?: string;
  /** Raw XML (`#raw` in the parser's metadata). */
  detEvento?: string;
}
interface EnvEventoLido {
  evento?: Array<{ infEvento?: InfEventoEnviado }>;
}
interface DetEventoCceLido {
  xCorrecao?: string;
}
interface InfEventoRetorno {
  tpAmb?: string;
  cStat?: string;
  xMotivo?: string;
  chNFe?: string;
  nSeqEvento?: string;
  nProt?: string;
}
interface RetEnvEventoLido {
  cStat?: string;
  xMotivo?: string;
  retEvento?: Array<{ infEvento?: InfEventoRetorno }>;
}

interface Enviado {
  readonly nSeqEvento: number;
  readonly tpEvento: string | null;
  readonly chNFe: string | null;
  readonly tpAmb: string | null;
  /** The registered text, XML-decoded ONCE — exactly what SEFAZ holds. */
  readonly xCorrecao: string | null;
}

interface Retorno {
  readonly cStat: string | null;
  readonly xMotivo: string | null;
  readonly eventos: readonly InfEventoRetorno[];
}

/** `parse` throws `NFeXmlError` when the root is missing; anything else is a bug. */
function tentarLer<T>(ler: () => T): T | null {
  try {
    return ler();
  } catch (err) {
    if (err instanceof NFeXmlError) return null;
    throw err;
  }
}

/**
 * The signed `<envEvento>` Flutter stored in `xml_enviado`. `null` = unreadable:
 * no root, not exactly one `<evento>`, or a `nSeqEvento` that is not 1–99.
 */
function lerEnviado(xml: string): Enviado | null {
  const env = tentarLer(() => parse<EnvEventoLido>('envEvento', xml));
  const eventos = env?.evento ?? [];
  if (eventos.length !== 1) return null;
  const inf = eventos[0]?.infEvento;
  if (inf === undefined) return null;
  if (inf.nSeqEvento === undefined || !/^[0-9]{1,2}$/.test(inf.nSeqEvento)) return null;
  const nSeqEvento = Number(inf.nSeqEvento);
  if (nSeqEvento < 1) return null;

  // ⚠️ The parser applies ONE decode. In the 2022–23 eras Flutter escaped the
  // text twice, so SEFAZ registered the literal `&quot;` — and that literal is
  // what comes out here, on purpose: this is the registered text (#1681).
  const detEvento = inf.detEvento;
  const det =
    typeof detEvento === 'string' && detEvento !== ''
      ? tentarLer(() => parse<DetEventoCceLido>('detEvento_e110110', detEvento))
      : null;

  return {
    nSeqEvento,
    tpEvento: inf.tpEvento ?? null,
    chNFe: inf.chNFe ?? null,
    tpAmb: inf.tpAmb ?? null,
    xCorrecao: det?.xCorrecao ?? null,
  };
}

/**
 * The `<retEnvEvento>` Flutter stored in `xml_retorno` — re-serialized by its
 * generated schema, not SEFAZ's raw bytes, but the same element tree. It is
 * also what the CC-e PDF reads (`parseCceRetorno` runs this same
 * `parse('retEnvEvento')`), so a record this pass reads, the PDF reads too.
 */
function lerRetorno(xml: string): Retorno | null {
  const ret = tentarLer(() => parse<RetEnvEventoLido>('retEnvEvento', xml));
  if (ret === null) return null;
  return {
    cStat: ret.cStat ?? null,
    xMotivo: ret.xMotivo ?? null,
    eventos: (ret.retEvento ?? []).map((r) => r.infEvento ?? {}),
  };
}

/* -------------------------------------------------------------------------- */
/*                                 Conversion                                 */
/* -------------------------------------------------------------------------- */

/** Why a legacy CC-e is NOT written. Every one is logged by path. */
export type MotivoRecusa =
  /** No `xml_enviado`: never sent (stuck at `iniciado`, or setup threw before the send). */
  | 'sem-xml'
  /** An XML is there but the parser cannot read it. */
  | 'ilegivel'
  /** The signed event is not a CC-e (`tpEvento` ≠ 110110). */
  | 'nao-cce'
  /** The reply names another sequence or NF-e than the event sent — never guessed. */
  | 'retorno-divergente'
  /** Neither the registered text nor `justificativa` fits the 15–1000 bound. */
  | 'xcorrecao-invalido'
  /** The built record failed `cartaCorrecaoSchema` (should be unreachable). */
  | 'fora-do-schema';

/** Something odd about a record that IS written. Logged; nothing is changed by it. */
export type Aviso =
  /** Registered with `tpAmb=2`: a homologação registration, not a production one. */
  | 'homologacao'
  /** Registered, but the reply carries no `nProt`; the PDF prints "—". */
  | 'sem-nprot'
  /** Flutter's `estado` disagrees with the reply's verdict (136 excepted, by decision). */
  | 'estado-legado-divergente'
  /** The registered text broke the bound; `justificativa` was used instead. */
  | 'xcorrecao-do-justificativa'
  /** No usable `timestamp`; the source document's create time was used. */
  | 'timestamp-ausente';

/**
 * What the written record means for the app's next sequence — derived from
 * the record by the app's own rule (`ocupaSequencia`), never decided here:
 * - `registrada` written `concluido`: registered, holds its number;
 * - `ocupada`    written `error`, but SEFAZ may hold its number — no verdict
 *                (the send threw), a 573, or an `nProt`;
 * - `livre`      written `error` after a SEFAZ rejection that frees its number.
 */
export type Papel = 'registrada' | 'ocupada' | 'livre';

export type Conversao =
  | {
      readonly ok: true;
      readonly registro: CartaCorrecao;
      readonly papel: Papel;
      readonly avisos: readonly Aviso[];
    }
  | {
      readonly ok: false;
      readonly motivo: MotivoRecusa;
      /** The event's sequence, when the signed XML was readable. */
      readonly nSeqEvento: number | null;
      /**
       * Whether SEFAZ may hold that sequence even though the app will never
       * see this CC-e — judged from what Flutter stored, by the same
       * `ocupaSequencia`. A never-sent document (`sem-xml`) holds nothing
       * unless Flutter recorded it as registered.
       */
      readonly podeOcupar: boolean;
    };

/** A non-empty string, or null. `''` is not a value in any of these fields. */
function texto(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null;
}

/** Legacy `cStat` is a `String?`; a stray number is kept as its digits. */
function codigo(v: unknown): string | null {
  if (typeof v === 'number' && Number.isInteger(v)) return String(v);
  return texto(v);
}

/** Does `v` pass the schema's own `xCorrecao` rule? No second copy of the bounds. */
function xCorrecaoValido(v: string | null): v is string {
  return v !== null && cartaCorrecaoSchema.shape.xCorrecao.safeParse(v).success;
}

/**
 * Flutter wrote `timestamp` as an integer of milliseconds. Accepted only when
 * the schema keeps it UNCHANGED: a µs-sized number would be silently rescaled
 * by the tolerant preprocess, and a legacy field holding one is not a legacy
 * ms value — so it falls back like an absent one, with a warning.
 */
function msDoLegado(v: unknown): number | null {
  if (typeof v === 'number') {
    const lido = cartaCorrecaoSchema.shape.timestamp.safeParse(v);
    return lido.success && lido.data === v ? v : null;
  }
  if (typeof v === 'object' && v !== null) {
    const toMillis = (v as { toMillis?: unknown }).toMillis;
    if (typeof toMillis === 'function') {
      const ms: unknown = toMillis.call(v);
      return typeof ms === 'number' && Number.isFinite(ms) ? ms : null;
    }
  }
  return null;
}

/**
 * Build the `cartacorrecao` record for one legacy `cce` document.
 *
 * `criadoEmMs` is the source snapshot's `createTime` in ms, the fallback when
 * the legacy `timestamp` is missing or unreadable (null when unknown).
 *
 * The verdict, from the reply — never from the legacy `estado`:
 *
 * | reply                                   | estado    | cStat written       | papel        |
 * |-----------------------------------------|-----------|---------------------|--------------|
 * | one `retEvento`, cStat 135 or 136       | concluido | the event's         | `registrada` |
 * | one `retEvento`, cStat 573              | error     | `'573'`             | `ocupada`    |
 * | one `retEvento`, any other cStat        | error     | the event's         | `livre` (1)  |
 * | `retEnvEvento` with no `retEvento`      | error     | the lote's          | `livre`      |
 * | more than one `retEvento`               | error     | `null` (no verdict) | `ocupada`    |
 * | no `xml_retorno` (exception mid-send)   | error     | as stored (`null`)  | `ocupada`    |
 *
 * (1) `ocupada` if the reply still carries an `nProt`. The `papel` column is
 * not decided here: it is `ocupaSequencia` applied to the written record.
 *
 * ⚠️ **136 → concluido is a decision (Lucas, 2026-12-02), not parity.** Flutter
 * stored it as `error`, but SEFAZ registered the event. `aguardandoVinculo` —
 * the port's own state for a 136 — is never written, because the sweep would
 * re-send every one of them to SEFAZ; the port's re-check of a 136 ends in
 * `concluido` anyway, so this writes where that path would land, minus the
 * SEFAZ round-trip. `cStat` stays `'136'`, so the record still says which it was.
 *
 * ⚠️ **More than one `retEvento` is written with NO cStat.** The lote's cStat
 * (128, "lote processado") is not a verdict on our event, and stored as the
 * record's cStat it would read as a rejection that frees the number. With no
 * verdict the record holds it, which is the truth: one of those events may be
 * ours.
 */
export function converterCce(dados: Record<string, unknown>, criadoEmMs: number | null): Conversao {
  const registradaNoLegado = dados.estado === ESTADO_ENVI_NFE_MSG.concluido;
  const cStatGuardado = codigo(dados.cStat);
  // A refused document that was at least built may hold its number unless
  // what Flutter stored proves a rejection — the app's own rule, on the
  // legacy fields. A never-built one holds nothing unless Flutter said it
  // registered (it cannot have).
  const podeOcuparLegado =
    registradaNoLegado ||
    ocupaSequencia({ estado: dados.estado as CartaCorrecao['estado'], cStat: cStatGuardado });
  const recusa = (motivo: MotivoRecusa, nSeqEvento: number | null): Conversao => ({
    ok: false,
    motivo,
    nSeqEvento,
    podeOcupar: motivo === 'sem-xml' ? registradaNoLegado : podeOcuparLegado,
  });

  const xmlEnviado = texto(dados.xml_enviado);
  if (xmlEnviado === null) return recusa('sem-xml', null);
  const enviado = lerEnviado(xmlEnviado);
  if (enviado === null) return recusa('ilegivel', null);
  if (enviado.tpEvento !== TP_EVENTO_CCE) return recusa('nao-cce', enviado.nSeqEvento);

  const avisos: Aviso[] = [];
  const xMotivoGuardado = texto(dados.xMotivo);
  const xmlRetorno = texto(dados.xml_retorno);

  let cStat: string | null;
  let xMotivo: string | null;
  let nProt: string | null = null;
  let registrada = false;

  if (xmlRetorno === null) {
    // The send threw after the XML was built: SEFAZ may or may not have
    // registered it. An error record with no verdict — it holds its number.
    cStat = cStatGuardado;
    xMotivo = xMotivoGuardado;
  } else {
    const retorno = lerRetorno(xmlRetorno);
    if (retorno === null) return recusa('ilegivel', enviado.nSeqEvento);
    const unico = retorno.eventos.length === 1 ? retorno.eventos[0] : undefined;
    if (unico === undefined) {
      // Zero events = a lote-level rejection: the lote's cStat IS the verdict.
      // More than one never happens for a one-event lote; if it did, one of
      // them may be ours, so there is no verdict (see the second ⚠️ above).
      cStat = retorno.eventos.length === 0 ? (retorno.cStat ?? cStatGuardado) : null;
      xMotivo = retorno.xMotivo ?? xMotivoGuardado;
    } else {
      if (unico.nSeqEvento !== undefined && Number(unico.nSeqEvento) !== enviado.nSeqEvento) {
        return recusa('retorno-divergente', enviado.nSeqEvento);
      }
      if (unico.chNFe !== undefined && enviado.chNFe !== null && unico.chNFe !== enviado.chNFe) {
        return recusa('retorno-divergente', enviado.nSeqEvento);
      }
      cStat = unico.cStat ?? cStatGuardado;
      xMotivo = unico.xMotivo ?? xMotivoGuardado;
      nProt = texto(unico.nProt);
      registrada = cStat !== null && CSTAT_REGISTRADO.has(cStat);
      if (registrada) {
        if (unico.tpAmb === '2' || enviado.tpAmb === '2') avisos.push('homologacao');
        if (nProt === null) avisos.push('sem-nprot');
      }
    }
  }

  const estado = registrada ? ESTADO_ENVI_NFE_MSG.concluido : ESTADO_ENVI_NFE_MSG.error;
  // Flutter wrote `concluido` iff the reply said 135 — so that is the
  // comparison; a 136 written `concluido` here is the decision, not a divergence.
  if (registradaNoLegado !== (registrada && cStat === '135')) {
    avisos.push('estado-legado-divergente');
  }

  let xCorrecao: string;
  const justificativa = texto(dados.justificativa)?.trim() ?? null;
  if (xCorrecaoValido(enviado.xCorrecao)) {
    xCorrecao = enviado.xCorrecao;
  } else if (xCorrecaoValido(justificativa)) {
    xCorrecao = justificativa;
    avisos.push('xcorrecao-do-justificativa');
  } else {
    return recusa('xcorrecao-invalido', enviado.nSeqEvento);
  }

  let timestamp = msDoLegado(dados.timestamp);
  if (timestamp === null) {
    timestamp = criadoEmMs;
    avisos.push('timestamp-ausente');
  }

  const lido = cartaCorrecaoSchema.safeParse({
    xCorrecao,
    nSeqEvento: enviado.nSeqEvento,
    xml_enviado: xmlEnviado,
    xml_retorno: xmlRetorno,
    cStat,
    xMotivo,
    nProt,
    error: texto(dados.error),
    // Flutter never stored the event's tpEmis, and the NF-e's is not the event's.
    tpEmis: null,
    // Terminal records only: both re-check fields are for `aguardandoVinculo`.
    proximaConsultaEm: null,
    retries: null,
    estado,
    timestamp,
    ultima_modificacao: timestamp,
  });
  if (!lido.success) return recusa('fora-do-schema', enviado.nSeqEvento);
  const registro = lido.data;
  const papel: Papel =
    registro.estado === ESTADO_ENVI_NFE_MSG.concluido
      ? 'registrada'
      : ocupaSequencia(registro)
        ? 'ocupada'
        : 'livre';
  return { ok: true, registro, papel, avisos };
}

/* -------------------------------------------------------------------------- */
/*                                 Convergence                                */
/* -------------------------------------------------------------------------- */

/**
 * The compared keys come from the schema itself, never a hand list: a field
 * added to `cartaCorrecaoSchema` that this comparison skipped would answer
 * `ja-igual` for exactly the records that need it.
 */
const CHAVES_REGISTRO = Object.keys(cartaCorrecaoSchema.shape) as readonly (keyof CartaCorrecao)[];

/**
 * Is the stored target already this record? Named-field comparison: every
 * field is a string, a number or null, and an absent key equals `null` (the
 * schema's own reading of an absent nullable field).
 */
export function registrosIguais(armazenado: unknown, calculado: CartaCorrecao): boolean {
  if (typeof armazenado !== 'object' || armazenado === null) return false;
  const bruto = armazenado as Record<string, unknown>;
  return CHAVES_REGISTRO.every((k) => (bruto[k] ?? null) === (calculado[k] ?? null));
}

export type Escrita = 'criar' | 'regravar' | 'ja-igual';

/**
 * What to do with the target. A rewrite is a whole-document `set`: the target
 * id is the legacy id, which only this pass ever writes — the new app creates
 * its CC-es with auto-ids, and the only in-place writer (the 136 re-check)
 * touches `aguardandoVinculo` records, which this pass never writes.
 */
export function planejarEscrita(armazenado: unknown, calculado: CartaCorrecao): Escrita {
  if (armazenado === undefined || armazenado === null) return 'criar';
  return registrosIguais(armazenado, calculado) ? 'ja-igual' : 'regravar';
}

/* -------------------------------------------------------------------------- */
/*                               Sequence audit                               */
/* -------------------------------------------------------------------------- */

/** One legacy CC-e, as the audit sees it: imported as a record, or refused. */
export type EntradaAuditoria =
  | { readonly nfe: string; readonly tipo: 'importada'; readonly registro: CartaCorrecao }
  | {
      readonly nfe: string;
      readonly tipo: 'recusada';
      readonly nSeqEvento: number | null;
      readonly podeOcupar: boolean;
    };

export type MotivoAuditoria =
  /**
   * A refused CC-e may hold a sequence at or above the next one (or one this
   * pass could not read): the app cannot see it, so its first send on this
   * NF-e may answer 573 — which the app resolves with one consSit (#1676).
   */
  | 'invisivel'
  /** The next sequence is past SEFAZ's 20 (GA03): the app refuses any new CC-e here. */
  | 'esgotada';

export interface ResultadoAuditoria {
  readonly nfe: string;
  /** What the app will send next: `proximaSequenciaCce` over the imported records. */
  readonly proxima: number;
  /** The sequences of the refused CC-es behind `invisivel`; `null` = unreadable. */
  readonly invisiveis: readonly (number | null)[];
  readonly motivos: readonly MotivoAuditoria[];
}

/**
 * The NF-es whose next CC-e may not go through cleanly.
 *
 * The app sends `proximaSequenciaCce` over its records — a max over every
 * record that may hold its number, so a gap or a duplicate in the imported
 * corpus is harmless. What it cannot account for is a CC-e it never sees: one
 * this pass refused that may still hold a sequence at SEFAZ. Each NF-e with
 * one of those at or above the next sequence (or with an unreadable one) is
 * returned, and so is one whose next sequence is past 20. This REPORTS — it
 * never fixes: who holds a sequence is a question for SEFAZ (consSit).
 */
export function auditarSequencias(entradas: readonly EntradaAuditoria[]): ResultadoAuditoria[] {
  const porNfe = new Map<string, EntradaAuditoria[]>();
  for (const e of entradas) {
    const lista = porNfe.get(e.nfe);
    if (lista) lista.push(e);
    else porNfe.set(e.nfe, [e]);
  }

  const resultado: ResultadoAuditoria[] = [];
  for (const [nfe, lista] of porNfe) {
    const registros: CartaCorrecao[] = [];
    const recusadas: Array<Extract<EntradaAuditoria, { tipo: 'recusada' }>> = [];
    for (const e of lista) {
      if (e.tipo === 'importada') registros.push(e.registro);
      else recusadas.push(e);
    }
    const proxima = proximaSequenciaCce(registros);
    const invisiveis = recusadas
      .filter((e) => e.podeOcupar && (e.nSeqEvento === null || e.nSeqEvento >= proxima))
      .map((e) => e.nSeqEvento)
      .sort((a, b) => (a ?? Number.POSITIVE_INFINITY) - (b ?? Number.POSITIVE_INFINITY));

    const motivos: MotivoAuditoria[] = [];
    if (invisiveis.length > 0) motivos.push('invisivel');
    if (proxima > NSEQ_EVENTO_CCE_MAX) motivos.push('esgotada');

    if (motivos.length > 0) resultado.push({ nfe, proxima, invisiveis, motivos });
  }
  return resultado.sort((a, b) => (a.nfe < b.nfe ? -1 : a.nfe > b.nfe ? 1 : 0));
}
