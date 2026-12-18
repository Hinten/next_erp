/**
 * **The price valve and its canary list** — what decides whether a Shopee price
 * send really WRITES (the production switch-on, 2026-12-18).
 *
 * Two operator-set variables, the Amazon / Loja Integrada valve shape so one
 * mental model covers every channel:
 *
 * - `SHOPEE_MODO_PRECO` — `off` | `dry-run` | `on`. Only the EXACT `on` writes
 *   and only the exact `dry-run` simulates; anything else (blank, unset, `ON`,
 *   ` on`, `true`, a typo) is `off`. `off` refuses both price routes (503
 *   `SHOPEE_PRECO_DESLIGADO`) and fails a running job at its next drain.
 * - `SHOPEE_CANARIO_PRECO` — which listings an `on` valve really writes to.
 *   Blank/unset = NO listing. Exactly `*` = every listing, and the only way to
 *   widen. Anything else is a comma-separated list of `<integracaoId>:<item_id>`
 *   (no spaces needed; surrounding spaces are trimmed), where `item_id` is
 *   Shopee's positive listing id without a leading zero. A malformed entry lists
 *   NOTHING, so a typo narrows and never widens; its POSITION is reported in the
 *   valve's log line, never its text.
 *
 * A listing that does not write is SIMULATED: it is read and decided exactly as
 * a live send would be (the same reads, gates and rows), and then nothing is
 * written — no `update_price`, no `update_kit_item`, no link stamp. Its rows
 * that WOULD have been sent come back `pulado` with motivo `simulacao`, carrying
 * the target and the current price, so a dry run is a full report of what the
 * live run would change.
 *
 * Both surfaces read their OWN copy: the App Hosting backend (the manual push
 * and the job's start route) and the functions codebase (the job's dispatches).
 * Set them ALIKE. The dispatch re-reads its copy on every dispatch, so a valve
 * changed by a redeploy mid-run applies from the next dispatch on.
 *
 * PURE: the environment is read by `./constantesPreco` (the folder's one reader
 * family) and handed here as raw strings.
 */

/** The three valve states. */
export type ModoPreco = 'off' | 'dry-run' | 'on';

/** The companion constant — code names a state instead of spelling it. */
export const MODO_PRECO = {
  off: 'off',
  dryRun: 'dry-run',
  on: 'on',
} as const satisfies Record<string, ModoPreco>;

/**
 * The code both price routes answer (503) while the valve is `off` — before the
 * conta, the shop read and any document. The web renders the sentence below as
 * the row's message (its generic backend-refusal path).
 */
export const CODIGO_PRECO_DESLIGADO = 'SHOPEE_PRECO_DESLIGADO';

/** The sentence of that 503 — no id, no value, nothing but the switch's name. */
export const MSG_PRECO_DESLIGADO =
  'O envio de preços à Shopee está desligado neste ambiente (SHOPEE_MODO_PRECO); nenhum preço foi enviado.';

/** The one canary value that opens an `on` valve to every listing. */
export const CANARIO_PRECO_TODOS = '*';

/** The parsed canary list. */
export type CanarioPreco =
  | { readonly tipo: 'nenhum' }
  | { readonly tipo: 'todos' }
  | {
      readonly tipo: 'lista';
      /** `<integracaoId>:<item_id>` keys, exactly as {@link chaveDoCanario} builds them. */
      readonly chaves: ReadonlySet<string>;
      /** How many comma-separated entries the value held, malformed ones included. */
      readonly entradas: number;
      /** 1-based positions of the malformed entries — never their text. */
      readonly malformadas: readonly number[];
    };

/** The valve as one surface read it. */
export interface ValvulaPreco {
  readonly modo: ModoPreco;
  /** `false` ⇔ the raw value was non-blank and not one of the three states (it reads `off`). */
  readonly modoReconhecido: boolean;
  readonly canario: CanarioPreco;
}

/**
 * A conta id as the canary accepts it — the Firestore auto-id alphabet plus `_`
 * and `-`, never `:` or `,` (they delimit the list).
 */
const CONTA_DO_CANARIO = /^[A-Za-z0-9_-]{1,128}$/;

/** Shopee's `item_id`: a positive integer, no sign, no leading zero, no exponent. */
const ITEM_DO_CANARIO = /^[1-9][0-9]{0,19}$/;

/** The canary key of one listing. */
export function chaveDoCanario(integracaoId: string, itemId: number): string {
  return `${integracaoId}:${String(itemId)}`;
}

/** The mode from its raw value — only the three exact spellings are states. */
function lerModo(bruto: string | undefined): { modo: ModoPreco; reconhecido: boolean } {
  if (bruto === MODO_PRECO.on) return { modo: MODO_PRECO.on, reconhecido: true };
  if (bruto === MODO_PRECO.dryRun) return { modo: MODO_PRECO.dryRun, reconhecido: true };
  if (bruto === MODO_PRECO.off) return { modo: MODO_PRECO.off, reconhecido: true };
  // Blank and unset are the documented default, not a typo.
  const vazio = bruto === undefined || bruto.trim() === '';
  return { modo: MODO_PRECO.off, reconhecido: vazio };
}

/** The canary list from its raw value. */
export function lerCanarioPreco(bruto: string | undefined): CanarioPreco {
  if (bruto === undefined || bruto.trim() === '') return { tipo: 'nenhum' };
  if (bruto.trim() === CANARIO_PRECO_TODOS) return { tipo: 'todos' };
  const partes = bruto.split(',');
  const chaves = new Set<string>();
  const malformadas: number[] = [];
  partes.forEach((parte, indice) => {
    const entrada = parte.trim();
    const separador = entrada.indexOf(':');
    const conta = separador < 0 ? '' : entrada.slice(0, separador);
    const item = separador < 0 ? '' : entrada.slice(separador + 1);
    if (!CONTA_DO_CANARIO.test(conta) || !ITEM_DO_CANARIO.test(item)) {
      malformadas.push(indice + 1);
      return;
    }
    chaves.add(`${conta}:${item}`);
  });
  return { tipo: 'lista', chaves, entradas: partes.length, malformadas };
}

/** The whole valve from the two raw values. */
export function lerValvulaPreco(
  modoBruto: string | undefined,
  canarioBruto: string | undefined,
): ValvulaPreco {
  const { modo, reconhecido } = lerModo(modoBruto);
  return { modo, modoReconhecido: reconhecido, canario: lerCanarioPreco(canarioBruto) };
}

/**
 * Whether ONE listing really writes: the valve is `on` AND the canary names it
 * (or is `*`). Everything else is simulated — never refused: an `off` valve is
 * refused at the surface, before any listing is considered.
 */
export function precoAoVivo(valvula: ValvulaPreco, integracaoId: string, itemId: number): boolean {
  if (valvula.modo !== MODO_PRECO.on) return false;
  const { canario } = valvula;
  if (canario.tipo === 'todos') return true;
  if (canario.tipo === 'nenhum') return false;
  return canario.chaves.has(chaveDoCanario(integracaoId, itemId));
}

/**
 * The valve for a log line: the mode, whether it was recognised, and the canary
 * as a SHAPE (`nenhum`, `todos`, or the entry counts and the malformed
 * positions) — never the listed ids, which name a shop's listings.
 */
export function descreverValvulaPreco(valvula: ValvulaPreco): Record<string, unknown> {
  const { canario } = valvula;
  return {
    modo: valvula.modo,
    modoReconhecido: valvula.modoReconhecido,
    canario:
      canario.tipo === 'lista'
        ? {
            tipo: canario.tipo,
            entradas: canario.entradas,
            validas: canario.chaves.size,
            malformadas: canario.malformadas,
          }
        : { tipo: canario.tipo },
  };
}
