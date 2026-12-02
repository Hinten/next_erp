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
 * `count(estado ∈ {concluido, aguardandoVinculo}) + 1`
 * (`apps/nfe/lib/nfe/orchestrator/carta-correcao.ts`) — a COUNT, never a max.
 * So `estado` here is not cosmetic: a registered CC-e written as anything but
 * `concluido` leaves the count one short and the next send collides (cStat 573).
 * And `aguardandoVinculo` is never written: the sweep picks up every such
 * record and RE-SENDS it to SEFAZ (`runProcessarPendentes.ts`).
 *
 * The registration outcome is read from the XML, never from the legacy
 * `estado` — Flutter stored a 136 (registered, not yet linked) as `error`, so
 * its `estado` undercounts exactly the case that matters. The legacy `estado`
 * only raises warnings.
 */
import { NFeXmlError, parse, TP_EVENTO_CCE } from '@delfrance/integrations-nfe';
import { cartaCorrecaoSchema, ESTADO_ENVI_NFE_MSG, type CartaCorrecao } from '@delfrance/schemas';

/** The legacy subcollection, and the one the port reads. */
export const COLECAO_LEGADA = 'cce';
export const COLECAO_NOVA = 'cartacorrecao';

/** SEFAZ answers that register the event and consume its `nSeqEvento`. */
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
 * What the record contributes to the new app's sequence count:
 * - `conta`     written `concluido`, so it is counted;
 * - `rejeitada` written `error` after a SEFAZ reply that did not register it;
 * - `incerta`   written `error` with NO usable reply — SEFAZ may hold the sequence.
 */
export type Papel = 'conta' | 'rejeitada' | 'incerta';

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
      /** Flutter called it `concluido`: a refusal here is a counted CC-e gone missing. */
      readonly registradaNoLegado: boolean;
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
 * | reply                                   | estado    | papel       |
 * |-----------------------------------------|-----------|-------------|
 * | one `retEvento`, cStat 135 or 136       | concluido | `conta`     |
 * | one `retEvento`, any other cStat (573…) | error     | `rejeitada` |
 * | `retEnvEvento` with no `retEvento`      | error     | `rejeitada` |
 * | more than one `retEvento`               | error     | `incerta`   |
 * | no `xml_retorno` (exception mid-send)   | error     | `incerta`   |
 *
 * ⚠️ **136 → concluido is a decision (Lucas, 2026-12-02), not parity.** Flutter
 * stored it as `error`, but SEFAZ registered the event, so its sequence is
 * spent: written as `error` the count stays short and the next CC-e on the NF-e
 * collides. `aguardandoVinculo` — the port's own state for a 136 — is never
 * written, because the sweep would re-send every one of them to SEFAZ. The
 * port's re-check of a 136 ends in `concluido` anyway (a 573 on re-send is
 * treated as registered), so this writes where that path would land, minus the
 * SEFAZ round-trip. `cStat` stays `'136'`, so the record still says which it was.
 */
export function converterCce(dados: Record<string, unknown>, criadoEmMs: number | null): Conversao {
  const registradaNoLegado = dados.estado === ESTADO_ENVI_NFE_MSG.concluido;
  const recusa = (motivo: MotivoRecusa): Conversao => ({ ok: false, motivo, registradaNoLegado });

  const xmlEnviado = texto(dados.xml_enviado);
  if (xmlEnviado === null) return recusa('sem-xml');
  const enviado = lerEnviado(xmlEnviado);
  if (enviado === null) return recusa('ilegivel');
  if (enviado.tpEvento !== TP_EVENTO_CCE) return recusa('nao-cce');

  const avisos: Aviso[] = [];
  const cStatGuardado = codigo(dados.cStat);
  const xMotivoGuardado = texto(dados.xMotivo);
  const xmlRetorno = texto(dados.xml_retorno);

  let cStat: string | null;
  let xMotivo: string | null;
  let nProt: string | null = null;
  let papel: Papel;

  if (xmlRetorno === null) {
    // The send threw after the XML was built: SEFAZ may or may not have
    // registered it. Kept as an error record; the audit weighs it.
    cStat = cStatGuardado;
    xMotivo = xMotivoGuardado;
    papel = 'incerta';
  } else {
    const retorno = lerRetorno(xmlRetorno);
    if (retorno === null) return recusa('ilegivel');
    const unico = retorno.eventos.length === 1 ? retorno.eventos[0] : undefined;
    if (unico === undefined) {
      cStat = retorno.cStat ?? cStatGuardado;
      xMotivo = retorno.xMotivo ?? xMotivoGuardado;
      // Zero events = a lote-level rejection. More than one never happens for
      // a one-event lote; if it did, one of them may be ours — not provable.
      papel = retorno.eventos.length === 0 ? 'rejeitada' : 'incerta';
    } else {
      if (unico.nSeqEvento !== undefined && Number(unico.nSeqEvento) !== enviado.nSeqEvento) {
        return recusa('retorno-divergente');
      }
      if (unico.chNFe !== undefined && enviado.chNFe !== null && unico.chNFe !== enviado.chNFe) {
        return recusa('retorno-divergente');
      }
      cStat = unico.cStat ?? cStatGuardado;
      xMotivo = unico.xMotivo ?? xMotivoGuardado;
      nProt = texto(unico.nProt);
      papel = cStat !== null && CSTAT_REGISTRADO.has(cStat) ? 'conta' : 'rejeitada';
      if (papel === 'conta') {
        if (unico.tpAmb === '2' || enviado.tpAmb === '2') avisos.push('homologacao');
        if (nProt === null) avisos.push('sem-nprot');
      }
    }
  }

  const estado = papel === 'conta' ? ESTADO_ENVI_NFE_MSG.concluido : ESTADO_ENVI_NFE_MSG.error;
  // Flutter wrote `concluido` iff the reply said 135 — so that is the
  // comparison; a 136 written `concluido` here is the decision, not a divergence.
  if (registradaNoLegado !== (papel === 'conta' && cStat === '135')) {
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
    return recusa('xcorrecao-invalido');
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
  if (!lido.success) return recusa('fora-do-schema');
  return { ok: true, registro: lido.data, papel, avisos };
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

/** One legacy CC-e, as the audit sees it. `perdida` = refused, but Flutter counted it. */
export interface EntradaAuditoria {
  readonly nfe: string;
  readonly nSeqEvento: number | null;
  readonly papel: Papel | 'perdida';
}

export type MotivoAuditoria =
  /** A registered sequence is missing below the highest one. */
  | 'lacuna'
  /** Two counted records share a sequence. */
  | 'duplicado'
  /** An uncertain send sits at or above the next sequence — it may be SEFAZ's already. */
  | 'incerto-acima'
  /** A CC-e Flutter counted was refused here, so the count is short by it. */
  | 'bloqueante';

export interface ResultadoAuditoria {
  readonly nfe: string;
  /** What the new app will send next: counted records + 1. */
  readonly proxima: number;
  readonly registradas: readonly number[];
  readonly incertas: readonly number[];
  readonly motivos: readonly MotivoAuditoria[];
}

/**
 * The NF-es whose next CC-e will collide with a sequence SEFAZ already holds.
 *
 * The new app sends `count + 1`, which is right only when the counted
 * sequences are exactly 1..count. Each NF-e that breaks that is returned with
 * why; an NF-e that is fine is not. This REPORTS — it never fixes: the true
 * holder of a sequence is a question for SEFAZ (consSit), not for this data.
 * Until #1676 lands, every NF-e listed here answers its next CC-e with 573.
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
    const seqs = (papel: EntradaAuditoria['papel']) =>
      lista
        .filter((e) => e.papel === papel && e.nSeqEvento !== null)
        .map((e) => e.nSeqEvento as number)
        .sort((a, b) => a - b);
    const registradas = seqs('conta');
    const incertas = seqs('incerta');
    const proxima = registradas.length + 1;
    const distintas = new Set(registradas);

    const motivos: MotivoAuditoria[] = [];
    const maior = registradas[registradas.length - 1] ?? 0;
    for (let k = 1; k <= maior; k += 1) {
      if (!distintas.has(k)) {
        motivos.push('lacuna');
        break;
      }
    }
    if (distintas.size < registradas.length) motivos.push('duplicado');
    if (incertas.some((s) => s >= proxima)) motivos.push('incerto-acima');
    if (lista.some((e) => e.papel === 'perdida')) motivos.push('bloqueante');

    if (motivos.length > 0) resultado.push({ nfe, proxima, registradas, incertas, motivos });
  }
  return resultado.sort((a, b) => (a.nfe < b.nfe ? -1 : a.nfe > b.nfe ? 1 : 0));
}
