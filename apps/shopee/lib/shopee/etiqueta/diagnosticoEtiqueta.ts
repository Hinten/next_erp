/**
 * The label route's diagnostic line: what ONE call did, in tokens.
 *
 * Added 2026-12-14, after the first real BR order stalled at the document step:
 * every call answered 202 `gerando-documento` for minutes, and no log said which
 * answer Shopee gave. The runner hands each step and each classified Shopee
 * answer to `deps.diagnostico` ({@link EventoDiagnosticoEtiqueta}); this module
 * collects them and builds the route's ONE line per call. It logs nothing
 * itself — the route does (rule 3 of `disciplinaDaPasta.test.ts`).
 *
 * ⚠️ PII: the line carries step slugs, Shopee's canonical CODE through
 * `codigoSeguro`, document status and type tokens through `tokenParaLog`, an
 * HTTP status, counts and the file's sniffed format and length. Never an order
 * number, a package number, a tracking number, an address, a byte of the file or
 * Shopee's sentence: the events cannot hold one, and the result summary below
 * names its fields one at a time.
 *
 * Pure: no clock, no I/O.
 */
import type { EventoDiagnosticoEtiqueta, ResultadoEtiqueta } from './executarEtiqueta';
import type { Progresso } from './pendenteEtiqueta';

/** The most events one line keeps; a longer call counts the rest in `eventosOmitidos`. */
export const MAX_EVENTOS_DIAGNOSTICO = 60;

/** The route's diagnostic line, as data. */
export interface LinhaDiagnosticoEtiqueta {
  /** `ResultadoEtiqueta['tipo']`, or `erro` when the runner threw. */
  readonly resultado: string;
  readonly acao?: string;
  readonly fase?: string;
  readonly tentarEmMs?: number;
  readonly progresso?: Progresso;
  readonly motivo?: string;
  readonly operacao?: string;
  readonly shopeeCode?: string;
  readonly formato?: string;
  readonly bytes?: number;
  readonly eventos: readonly string[];
  readonly eventosOmitidos: number;
}

/** One event, as one short string. */
export function textoDoEvento(e: EventoDiagnosticoEtiqueta): string {
  switch (e.tipo) {
    case 'acao':
      return `acao:${e.acao}`;
    case 'falha': {
      const http = e.httpStatus === null ? '' : `:http${String(e.httpStatus)}`;
      return `falha:${e.op}:${e.origem}:${e.code ?? '-'}${http}=>${e.veredito}`;
    }
    case 'tipo-documento':
      return `tipo-documento:${e.tipoDocumento}`;
    case 'documento':
      return `documento:${e.status}`;
  }
}

/** The result's own fields, named one at a time. `null` = the runner threw. */
function resumoDoResultado(
  r: ResultadoEtiqueta | null,
): Omit<LinhaDiagnosticoEtiqueta, 'eventos' | 'eventosOmitidos'> {
  if (r === null) return { resultado: 'erro' };
  switch (r.tipo) {
    case 'bytes':
      return { resultado: r.tipo, formato: r.formato, bytes: r.bytes.byteLength };
    case 'pendente': {
      const c = r.corpo;
      return c.acao === 'aguardar'
        ? {
            resultado: r.tipo,
            acao: c.acao,
            fase: c.fase,
            tentarEmMs: c.tentarEmMs,
            progresso: c.progresso,
          }
        : { resultado: r.tipo, acao: c.acao, fase: c.fase, progresso: c.progresso };
    }
    case 'recusa':
      return {
        resultado: r.tipo,
        motivo: r.motivo,
        ...(r.operacao === undefined ? {} : { operacao: r.operacao }),
        ...(r.shopeeCode === undefined ? {} : { shopeeCode: r.shopeeCode }),
      };
    case 'nfe-pendente':
    case 'sem-permissao':
    case 'formato-desconhecido':
    case 'simulado':
      return { resultado: r.tipo };
  }
}

/** Collects one call's events; `linha` builds the route's line. */
export interface ColetorDiagnosticoEtiqueta {
  readonly registrar: (evento: EventoDiagnosticoEtiqueta) => void;
  readonly linha: (r: ResultadoEtiqueta | null) => LinhaDiagnosticoEtiqueta;
}

/** A fresh collector for ONE call. */
export function coletorDiagnosticoEtiqueta(): ColetorDiagnosticoEtiqueta {
  const eventos: string[] = [];
  let omitidos = 0;
  return {
    registrar: (evento) => {
      if (eventos.length < MAX_EVENTOS_DIAGNOSTICO) eventos.push(textoDoEvento(evento));
      else omitidos += 1;
    },
    linha: (r) => ({ ...resumoDoResultado(r), eventos: [...eventos], eventosOmitidos: omitidos }),
  };
}
