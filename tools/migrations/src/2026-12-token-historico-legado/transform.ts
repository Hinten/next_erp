/**
 * Pure decision for the post-cutover prune of the legacy OAuth token history
 * (#2248). No Firestore here: see `migrate.ts` for the I/O and
 * `tools/migrations/token-historico-legado.README.md` for the runbook.
 *
 * The legacy Flutter app appended one document per OAuth refresh to each token
 * subcollection and never deleted the old one, so the migrated corpus carries a
 * long history of superseded credentials. This module decides, per parent and
 * per subcollection, which documents a reader in THIS repo can still select —
 * those stay — and which no reader can ever reach — those go.
 *
 * ⚠️ **The only field a decision ever sees is `expires_in`**, and only for the
 * subcollection whose reader orders by it. Token bodies never reach this module,
 * so no caller can log, print or serialize a credential through it.
 */
import { TOKEN_DURAVEL_DOC_ID_ATUAL } from '@delfrance/schemas';

/**
 * How a subcollection's documents are judged:
 *  - `leitorPorExpiresIn`: a reader in this repo takes the newest document by
 *    `expires_in` (`apps/mercado-livre/lib/marketplace/core/tokenStore.ts`:
 *    `orderBy('expires_in', 'desc').limit(1)`), so what it would pick stays;
 *  - `semLeitor`: nothing in this repo reads the subcollection, so every
 *    document goes.
 */
export type Regra = 'leitorPorExpiresIn' | 'semLeitor';

/** The two parent collections whose token subcollections are pruned. */
export type ColecaoPai = 'integracao' | 'metodo_pgto';

export interface Subcolecao {
  readonly pai: ColecaoPai;
  /** The exact subcollection name. The script never enumerates a parent's subcollections. */
  readonly nome: string;
  readonly regra: Regra;
}

/**
 * Every subcollection this pass touches, matched by exact name, each with the
 * rule its reader dictates (checked against this repo's code for #2248):
 *
 *  - `tokenDuravel` (Mercado Livre): the ML token store reads the newest by
 *    `expires_in`, across Flutter's auto-ids and this app's own `current`.
 *  - `token6h`: no consumer in this repo (`packages/schemas/src/integracao.ts`).
 *  - `tokenMagalu`: Magalu is not ported; nothing reads it.
 *  - `actokshopee`: Shopee reads `credenciais/current` only.
 *  - `token6hmp`, `tokenDuravelmp`: Mercado Pago reads `credenciais/current` only.
 *
 * ⚠️ `tokenoaut` is deliberately ABSENT: window item W3
 * (`2026-10-amazon-tokenoaut-legado`) deletes all of it inside the window. Live
 * stores beside these (`credenciais`, `oauthState`, `usuariosTeste`, …) are
 * never named, so they are never touched.
 */
export const SUBCOLECOES: readonly Subcolecao[] = [
  { pai: 'integracao', nome: 'tokenDuravel', regra: 'leitorPorExpiresIn' },
  { pai: 'integracao', nome: 'token6h', regra: 'semLeitor' },
  { pai: 'integracao', nome: 'tokenMagalu', regra: 'semLeitor' },
  { pai: 'integracao', nome: 'actokshopee', regra: 'semLeitor' },
  { pai: 'metodo_pgto', nome: 'token6hmp', regra: 'semLeitor' },
  { pai: 'metodo_pgto', nome: 'tokenDuravelmp', regra: 'semLeitor' },
];

/** The single field the `leitorPorExpiresIn` reader orders by. */
export const CAMPO_DO_LEITOR = 'expires_in';

/**
 * The document id this app writes its own Mercado Livre credential under. It is
 * ALWAYS kept: it is the only id this app writes, so keeping it makes a refresh
 * that lands while the pass runs harmless.
 */
export const DOC_ID_ATUAL = TOKEN_DURAVEL_DOC_ID_ATUAL;

/** Documents per key page, and per delete batch (Firestore caps a batch at 500). */
export const TAMANHO_DA_PAGINA = 300;

/** The `field` column of a JSONL row: the whole document goes or stays, never one field of it. */
export const ROTULO_DO_REGISTRO = 'documento';

/** The pass that owns `tokenoaut`, named in the refusal of a `--target tokenoaut`. */
const PASSAGEM_DO_TOKENOAUT = 'amazon-tokenoaut-legado';

/** A `--target` that names no subcollection of this pass. */
export class SubcolecaoDesconhecidaError extends Error {
  constructor(readonly nome: string) {
    super(
      nome === 'tokenoaut'
        ? `tokenoaut não é desta passagem: a ${PASSAGEM_DO_TOKENOAUT} (item W3 da janela) apaga tudo nela.`
        : `--target ${nome}: não é uma subcoleção desta passagem. Válidas: ` +
            SUBCOLECOES.map((s) => s.nome).join(', '),
    );
    this.name = 'SubcolecaoDesconhecidaError';
  }
}

/**
 * The subcollections a run covers: every one when `--target` was not passed,
 * else exactly the named ones, in table order. Exact names only: a near-miss
 * (`tokenduravel`, `TokenDuravel`) is refused, never matched loosely.
 */
export function selecionarSubcolecoes(alvos: readonly string[]): Subcolecao[] {
  if (alvos.length === 0) return [...SUBCOLECOES];
  for (const nome of alvos) {
    if (!SUBCOLECOES.some((s) => s.nome === nome)) throw new SubcolecaoDesconhecidaError(nome);
  }
  return SUBCOLECOES.filter((s) => alvos.includes(s.nome));
}

/** One document of a key walk: its id, and its `expires_in` when the rule reads it. */
export interface LinhaDoToken {
  readonly id: string;
  /**
   * The stored `expires_in`, exactly as read. `undefined` means the field is
   * ABSENT (Firestore cannot store `undefined`); `null` is a stored null. Never
   * read for a `semLeitor` subcollection.
   */
  readonly expiresIn?: unknown;
}

/** Why a document stays. */
export type MotivoDeManter = 'escolhido-pelo-leitor' | 'current' | 'nao-ordenavel';

export interface PlanoDaSubcolecao {
  /** Documents that stay, in input (key) order, each with the strongest reason. */
  readonly manter: ReadonlyArray<{ readonly id: string; readonly motivo: MotivoDeManter }>;
  /** Documents that go, in input (key) order. */
  readonly apagar: readonly string[];
}

/** Two rows with one id: a key walk that read a document twice, never a plan input. */
export class LinhaDuplicadaError extends Error {
  constructor(readonly id: string) {
    super(`documento lido duas vezes na caminhada por chave: ${id}`);
    this.name = 'LinhaDuplicadaError';
  }
}

/**
 * Whether a stored `expires_in` can be ranked the way the reader ranks it. Only
 * a FINITE number can: Flutter and this app both write int millis since epoch.
 * Anything else that is present (a stored null, a string, a Timestamp, NaN,
 * ±Infinity) sits somewhere in Firestore's cross-type order, where it could be
 * the reader's pick — so it is never deleted on a guess.
 */
function ordenavel(valor: unknown): valor is number {
  return typeof valor === 'number' && Number.isFinite(valor);
}

/**
 * Decide what stays and what goes in one parent's subcollection.
 *
 * `semLeitor`: every document goes — a document named `current` included,
 * because no reader keys on it there.
 *
 * `leitorPorExpiresIn`: what stays is every document the reader could select,
 * plus `current`:
 *  - every document tied at the highest finite `expires_in` — keeping every tie
 *    makes the decision independent of Firestore's `__name__` tie-break;
 *  - `current`, whatever its `expires_in`;
 *  - every document whose `expires_in` is present but not a finite number.
 * A document whose `expires_in` is ABSENT goes: the reader's `orderBy` never
 * returns it (`tokenStore.firestore.test.ts`, A3).
 *
 * The highest `expires_in` decides, never the highest id: auto-ids are random,
 * so the newest token can sit anywhere in key order.
 *
 * **Idempotent by construction**: re-planning only the documents kept leaves
 * the same maximum, the same `current` and the same unrankable ones, so nothing
 * more goes.
 */
export function planoDaSubcolecao(
  regra: Regra,
  linhas: readonly LinhaDoToken[],
): PlanoDaSubcolecao {
  const vistos = new Set<string>();
  for (const { id } of linhas) {
    if (vistos.has(id)) throw new LinhaDuplicadaError(id);
    vistos.add(id);
  }
  if (regra === 'semLeitor') return { manter: [], apagar: linhas.map((l) => l.id) };

  let maximo = Number.NEGATIVE_INFINITY;
  for (const { expiresIn } of linhas) {
    if (ordenavel(expiresIn) && expiresIn > maximo) maximo = expiresIn;
  }
  const manter: Array<{ id: string; motivo: MotivoDeManter }> = [];
  const apagar: string[] = [];
  for (const { id, expiresIn } of linhas) {
    if (ordenavel(expiresIn) && expiresIn === maximo) {
      manter.push({ id, motivo: 'escolhido-pelo-leitor' });
    } else if (id === DOC_ID_ATUAL) {
      manter.push({ id, motivo: 'current' });
    } else if (expiresIn !== undefined && !ordenavel(expiresIn)) {
      manter.push({ id, motivo: 'nao-ordenavel' });
    } else {
      apagar.push(id);
    }
  }
  return { manter, apagar };
}

/**
 * Whether the LIVE reader query agrees with the plan: the document Firestore
 * itself answers to `orderBy('expires_in', 'desc').limit(1)` must be one the
 * plan keeps. `null` (the query returned nothing) agrees only when no document
 * holds a present `expires_in`, since the query returns any such document.
 *
 * A disagreement means the corpus holds a shape this module does not model, and
 * the pass refuses to delete anything at all.
 */
export function leitorConfere(
  plano: PlanoDaSubcolecao,
  linhas: readonly LinhaDoToken[],
  idDoLeitor: string | null,
): boolean {
  if (idDoLeitor === null) return linhas.every((l) => l.expiresIn === undefined);
  return plano.manter.some((m) => m.id === idDoLeitor);
}

/**
 * The ids allowed to remain after `--apply`: what the plan kept, plus `current`
 * under the reader rule — this app may write it while the pass runs, and that
 * write is the live credential, never history.
 */
export function idsPermitidosDepois(regra: Regra, plano: PlanoDaSubcolecao): Set<string> {
  const permitidos = new Set(plano.manter.map((m) => m.id));
  if (regra === 'leitorPorExpiresIn') permitidos.add(DOC_ID_ATUAL);
  return permitidos;
}

/**
 * How a parent is reported:
 *  - its `tipo` when that is a finite number;
 *  - `'orfa'` when the parent document does not exist (`listDocuments()` still
 *    returns a parent that only holds subcollections — exactly the token
 *    documents a walk over existing parents would miss);
 *  - `'desconhecido'` when the parent exists but its `tipo` is not a number.
 */
export type TipoRelatorio = number | 'orfa' | 'desconhecido';

export function tipoRelatorioDe(existe: boolean, tipo: unknown): TipoRelatorio {
  if (!existe) return 'orfa';
  return typeof tipo === 'number' && Number.isFinite(tipo) ? tipo : 'desconhecido';
}

/** What a JSONL row says about a document: its subcollection and its parent's type, never a value. */
export interface DescricaoDoDocumento {
  readonly subcolecao: string;
  readonly tipo: TipoRelatorio;
}

/** The `from` / `to` pair of a deleted document's JSONL row. */
export function descreverRemocao(descricao: DescricaoDoDocumento): {
  from: DescricaoDoDocumento;
  to: 'apagado';
} {
  return { from: { subcolecao: descricao.subcolecao, tipo: descricao.tipo }, to: 'apagado' };
}

/** A `count()` that is not a non-negative safe integer: an I/O bug, never a census input. */
export class ContagemInvalidaError extends Error {
  constructor(contagem: number) {
    super(`contagem de subcoleção de token inválida: ${String(contagem)}`);
    this.name = 'ContagemInvalidaError';
  }
}

export interface LinhaDoCenso {
  /** Parents holding at least one document of the subcollection. */
  contas: number;
  /** Of those, parents whose own document is missing. */
  orfas: number;
  /** Documents of the subcollection under the listed parents. */
  documentos: number;
}

/** Census of one subcollection from its per-parent counts. */
export function censoDaSubcolecao(
  porPai: ReadonlyArray<{ existe: boolean; contagem: number }>,
): LinhaDoCenso {
  const censo: LinhaDoCenso = { contas: 0, orfas: 0, documentos: 0 };
  for (const { existe, contagem } of porPai) {
    if (!Number.isSafeInteger(contagem) || contagem < 0) throw new ContagemInvalidaError(contagem);
    if (contagem === 0) continue;
    censo.contas += 1;
    if (!existe) censo.orfas += 1;
    censo.documentos += contagem;
  }
  return censo;
}
