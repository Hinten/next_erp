import { naoDocId } from '@delfrance/schemas';
import { DocumentReference } from 'firebase-admin/firestore';
import type { Campo } from './campos';

/**
 * Pure decision for `outer-ref-formato`: what one stored ref value is, and what
 * a document's patch looks like. No Firestore I/O, no schema introspection.
 *
 * ---- The verdicts (per VALUE — an array of refs yields one per element):
 *  - `ausente`: `undefined` / `null`, or the array/map holding it is absent.
 *  - `canonico`: already the canonical form — never written.
 *  - `normalizavel`: a recognised wire form of the SAME document path; only the
 *    PREFIX changes. The path segments, the id included, are copied byte for
 *    byte — never trimmed, re-cased or re-split — so `clientes/a` becomes
 *    `documents/clientes/a` and never `documents/clientes/A`.
 *  - `desconhecido`: anything else — REPORTED, never written. Rewriting a value
 *    nobody understands turns an obvious data problem into a plausible wrong
 *    pointer (the `deposito-outer-ref` discipline).
 *
 * ---- The forms `normalizavel` recognises (`forma`):
 *  - `bare` — `<col>/<id>` (expected from reading the code, #955; none was found
 *    on the production copy — see the runbook);
 *  - `documents` — `documents/<col>/<id>`: the canonical form of a REF field,
 *    and a path to fold on an ID field;
 *  - `barra-inicial` — `/documents/<col>/<id>` or `/<col>/<id>` (what the
 *    legacy `DocumentId.pathWithDocuments` itself normalises, `types.dart:169`);
 *  - `nome-de-recurso` — `projects/<p>/databases/<d>/documents/<col>/<id>`;
 *  - `nativa` — a native Firestore `reference` value instead of a string: no
 *    reader in this repo can follow it (`toOuterRefOrNull` returns `null` for a
 *    non-string), and an export/import carries it verbatim.
 *
 * The collection a REF names is reported (`cadeia`), never enforced — see
 * `campos.ts`. An ID field (`idDe`) additionally requires a ROOT document of
 * `idDe`, since folding a path to its last segment only means the same thing
 * when the path names that collection.
 *
 * Idempotent by construction: every written value is `canonico` on a re-run.
 */

export type Forma = 'bare' | 'documents' | 'barra-inicial' | 'nome-de-recurso' | 'nativa';

export type Motivo =
  /** Neither a string nor a native reference. */
  | 'nao-string'
  | 'vazio'
  /** `a//b`, a trailing `/`, a prefix with nothing after it. */
  | 'segmento-vazio'
  /** A single segment where a path was expected (`abc`, `documents/abc`). */
  | 'sem-colecao'
  /** Ends on a collection (`documents/col/id/sub`) — not a document. */
  | 'segmentos-impares'
  /** ID field: a subcollection document, not a root one. */
  | 'caminho-aninhado'
  /** ID field: a path into another collection than `idDe`. */
  | 'colecao-inesperada'
  /** ID field: `.` / `..`, which Firestore reserves. */
  | 'id-invalido'
  /** `a.b` where `a` holds something, but not a map. */
  | 'pai-nao-mapa'
  /** The holder of an `a[]` path is not an array. */
  | 'nao-lista'
  /** An element of an `a[].b` array is not a map. */
  | 'elemento-nao-mapa';

export type Veredito =
  | { tipo: 'ausente' }
  | { tipo: 'canonico'; cadeia: string }
  | { tipo: 'normalizavel'; forma: Forma; para: string; cadeia: string }
  | { tipo: 'desconhecido'; motivo: Motivo };

const NOME_DE_RECURSO = /^projects\/[^/]+\/databases\/[^/]+\/documents\/(.*)$/;

function lerForma(valor: string): { forma: Forma; resto: string } {
  const recurso = NOME_DE_RECURSO.exec(valor);
  if (recurso) return { forma: 'nome-de-recurso', resto: recurso[1] ?? '' };
  if (valor.startsWith('/documents/')) {
    return { forma: 'barra-inicial', resto: valor.slice('/documents/'.length) };
  }
  if (valor.startsWith('documents/')) {
    return { forma: 'documents', resto: valor.slice('documents/'.length) };
  }
  if (valor.startsWith('/')) return { forma: 'barra-inicial', resto: valor.slice(1) };
  return { forma: 'bare', resto: valor };
}

const desconhecido = (motivo: Motivo): Veredito => ({ tipo: 'desconhecido', motivo });

/** `clientes/C1/enderecos/E1` → `clientes/enderecos`. */
function cadeiaDe(segs: readonly string[]): string {
  return segs.filter((_, i) => i % 2 === 0).join('/');
}

function comoRef(forma: Forma, segs: readonly string[]): Veredito {
  if (segs.length < 2) return desconhecido('sem-colecao');
  if (segs.length % 2 === 1) return desconhecido('segmentos-impares');
  const cadeia = cadeiaDe(segs);
  if (forma === 'documents') return { tipo: 'canonico', cadeia };
  return { tipo: 'normalizavel', forma, para: `documents/${segs.join('/')}`, cadeia };
}

function comoId(forma: Forma, segs: readonly string[], idDe: string): Veredito {
  if (forma === 'bare' && segs.length === 1) {
    return naoDocId(segs[0]) ? desconhecido('id-invalido') : { tipo: 'canonico', cadeia: idDe };
  }
  if (segs.length < 2) return desconhecido('sem-colecao');
  if (segs.length % 2 === 1) return desconhecido('segmentos-impares');
  if (segs.length > 2) return desconhecido('caminho-aninhado');
  const [colecao, id] = segs;
  if (colecao !== idDe) return desconhecido('colecao-inesperada');
  if (naoDocId(id)) return desconhecido('id-invalido');
  return { tipo: 'normalizavel', forma, para: id as string, cadeia: idDe };
}

/** Classify ONE stored value of `campo`. Total over any input. */
export function classificarRef(valor: unknown, campo: Pick<Campo, 'idDe'>): Veredito {
  if (valor === undefined || valor === null) return { tipo: 'ausente' };

  let forma: Forma;
  let resto: string;
  if (valor instanceof DocumentReference) {
    forma = 'nativa';
    resto = valor.path;
  } else if (typeof valor !== 'string') {
    return desconhecido('nao-string');
  } else if (valor === '') {
    return desconhecido('vazio');
  } else {
    ({ forma, resto } = lerForma(valor));
  }

  const segs = resto.split('/');
  if (segs.some((s) => s === '')) return desconhecido('segmento-vazio');
  return campo.idDe === undefined ? comoRef(forma, segs) : comoId(forma, segs, campo.idDe);
}

// ---------------------------------------------------------------- documents

/** A `campos.ts` path split at its `[]`. */
interface CaminhoLido {
  /** Dotted segments up to the `[]` (the whole path when there is none). */
  ate: string[];
  /** `null` = no `[]`; `[]` = `a[]`; otherwise the segments after `a[].`. */
  depois: string[] | null;
}

export function lerCaminho(caminho: string): CaminhoLido {
  const partes = caminho.split('[]');
  if (partes.length > 2) throw new Error(`campos.ts: mais de um [] em ${caminho}`);
  const [ate = '', depois] = partes;
  if (depois === undefined) return { ate: ate.split('.'), depois: null };
  if (depois !== '' && !depois.startsWith('.')) {
    throw new Error(`campos.ts: [] deve encerrar um segmento em ${caminho}`);
  }
  return { ate: ate.split('.'), depois: depois === '' ? [] : depois.slice(1).split('.') };
}

/**
 * The fields one walk fetches (`select(...)`): the TOP-LEVEL field of each path,
 * deduplicated, in table order. Never `a.b` alone: where `a` is not a map,
 * Firestore returns nothing for `a.b`, and a wrong-shaped parent would read as
 * absent instead of `pai-nao-mapa`.
 */
export function camposLidos(campos: readonly Campo[]): string[] {
  return [...new Set(campos.map((c) => lerCaminho(c.caminho).ate[0] ?? ''))];
}

function ehMapa(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * The value at `segs`. A null or missing parent makes it absent; any other
 * parent that is not a map is returned itself, flagged `paiErrado`.
 */
function ler(raiz: unknown, segs: readonly string[]): { valor: unknown; paiErrado: boolean } {
  let atual = raiz;
  for (const s of segs) {
    if (atual === undefined || atual === null) return { valor: undefined, paiErrado: false };
    if (!ehMapa(atual)) return { valor: atual, paiErrado: true };
    atual = atual[s];
  }
  return { valor: atual, paiErrado: false };
}

/** Copy-on-write set: every map on the path is cloned, every sibling kept as is. */
function gravar(
  raiz: Record<string, unknown>,
  segs: readonly string[],
  valor: unknown,
): Record<string, unknown> {
  const [primeiro, ...resto] = segs;
  if (primeiro === undefined) return raiz;
  const filho = raiz[primeiro];
  return {
    ...raiz,
    [primeiro]: resto.length === 0 ? valor : gravar(ehMapa(filho) ? filho : {}, resto, valor),
  };
}

/** One value read, with what was decided about it. */
export interface Observacao {
  /** The table path (`fotos[].arquivoOuterRef`). */
  campo: string;
  /** The array index, or `null` for a plain path / a whole-array verdict. */
  indice: number | null;
  valor: unknown;
  veredito: Veredito;
}

export interface PlanoDocumento {
  /**
   * `update()` data: a dotted field path (or an array field, whole) → its new
   * value. Empty means nothing to write.
   */
  patch: Record<string, unknown>;
  /** Every value read, for the report and for the `skip` lines. */
  observacoes: Observacao[];
}

/**
 * Plan one document. `bloqueados` (paths) are classified and observed like the
 * rest but never enter the patch — `esquema.ts` `camposBloqueados` says why.
 */
export function planejarDocumento(
  campos: readonly Campo[],
  data: Record<string, unknown>,
  bloqueados: ReadonlySet<string> = new Set(),
): PlanoDocumento {
  const patch: Record<string, unknown> = {};
  const observacoes: Observacao[] = [];
  const porLista = new Map<string, Array<{ campo: Campo; depois: string[] }>>();

  for (const campo of campos) {
    const { ate, depois } = lerCaminho(campo.caminho);
    if (depois !== null) {
      const chave = ate.join('.');
      porLista.set(chave, [...(porLista.get(chave) ?? []), { campo, depois }]);
      continue;
    }
    const { valor, paiErrado } = ler(data, ate);
    const veredito = paiErrado ? desconhecido('pai-nao-mapa') : classificarRef(valor, campo);
    observacoes.push({ campo: campo.caminho, indice: null, valor, veredito });
    if (veredito.tipo === 'normalizavel' && !bloqueados.has(campo.caminho)) {
      patch[campo.caminho] = veredito.para;
    }
  }

  for (const [chave, membros] of porLista) {
    const { valor: lista, paiErrado } = ler(data, chave.split('.'));
    if (paiErrado || !Array.isArray(lista)) {
      const veredito: Veredito = paiErrado
        ? desconhecido('pai-nao-mapa')
        : lista === undefined || lista === null
          ? { tipo: 'ausente' }
          : desconhecido('nao-lista');
      for (const { campo } of membros) {
        observacoes.push({ campo: campo.caminho, indice: null, valor: lista, veredito });
      }
      continue;
    }

    const nova: unknown[] = [...(lista as unknown[])];
    let mudou = false;
    nova.forEach((elemento, indice) => {
      for (const { campo, depois } of membros) {
        if (depois.length > 0 && !ehMapa(elemento)) {
          const veredito = desconhecido('elemento-nao-mapa');
          observacoes.push({ campo: campo.caminho, indice, valor: elemento, veredito });
          continue;
        }
        const { valor, paiErrado: erradoDentro } = ler(elemento, depois);
        const veredito = erradoDentro ? desconhecido('pai-nao-mapa') : classificarRef(valor, campo);
        observacoes.push({ campo: campo.caminho, indice, valor, veredito });
        if (veredito.tipo !== 'normalizavel' || bloqueados.has(campo.caminho)) continue;
        const atual = nova[indice];
        nova[indice] =
          depois.length === 0
            ? veredito.para
            : gravar(atual as Record<string, unknown>, depois, veredito.para);
        mudou = true;
      }
    });
    if (mudou) patch[chave] = nova;
  }

  return { patch, observacoes };
}

/** `fotos[].arquivoOuterRef` + 3 → `fotos[3].arquivoOuterRef`. */
export function rotulo(campo: string, indice: number | null): string {
  return indice === null ? campo : campo.replace('[]', `[${indice}]`);
}

/**
 * A value made JSON-safe for the JSONL log: a native reference becomes
 * `{ referenciaNativa: <path> }` (its own object graph is circular), recursively
 * through arrays and maps; everything else passes through.
 */
export function paraLog(valor: unknown): unknown {
  if (valor instanceof DocumentReference) return { referenciaNativa: valor.path };
  if (Array.isArray(valor)) return valor.map(paraLog);
  if (ehMapa(valor)) {
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, paraLog(v)]));
  }
  return valor;
}
