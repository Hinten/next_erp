/** One attribute value as Mercado Livre states it: `value_name` already carries its unit. */
export interface ValorAtributoMl {
  value_id?: string | null;
  value_name?: string | null;
}

/**
 * The `value_name` a stored attribute goes out with: the unit appended
 * (`"55 cm"`), and none at all for "does not apply" (`value_id: '-1'`).
 */
export function nomeEnviadoAoMl(attr: ValorAtributoMl & { unit_id?: string | null }) {
  if (attr.value_id === '-1' || attr.value_name == null) return null;
  return [attr.value_name, attr.unit_id].filter(Boolean).join(' ').trim();
}

/**
 * Does ML already hold the value the ERP means to send? The fold that decides
 * whether a grouping attribute of a User-Products listing is being EDITED. On
 * publish a `false` refuses the republish and a `true` lets the attribute be
 * dropped from the PUT as unchanged; in the catalog MCP a `false` refuses the
 * proposal. Both surfaces must agree, so there is one copy.
 *
 * - Both sides carry a `value_id` → equal iff the ids are equal. An id is ML's
 *   own canonical value, so two ids are two values even when their names read
 *   alike (the message shows both ids for exactly that case).
 * - Otherwise the `value_name`s, folded by trim, inner-whitespace collapse and
 *   pt-BR lower-casing — ML canonicalises a typed value's capitalisation when it
 *   matches one of its own (`azul` comes back as `Azul`). Names can only PROVE
 *   equality when BOTH sides carry one: an id on one side with no name on the
 *   other (an id-only value, or the editor's N/A, sent as
 *   `{ value_id: '-1', value_name: null }`) has nothing to compare, so it is NOT
 *   equal — folding both missing names to "equal" let an N/A or id-only edit
 *   against an attribute ML lacks through as "unchanged", and the builder then
 *   dropped it from the PUT in silence.
 * - Nothing on either side (no id, no name) is equal; a value on one side only
 *   is not.
 *
 * ⚠️ NEAR-MISSES that must stay DISTINCT, pinned in the ML app's
 * `agrupamentoUp.test.ts`: accents (`Pêssego` ≠ `Pessego`), a longer value
 * (`Azul` ≠ `Azul Marinho`), a hyphen (`X-1` ≠ `X 1`), sizes (`P` ≠ `PP`),
 * decimals (`38` ≠ `38,5`) and leading zeros (`01` ≠ `1`). Folding any of those
 * would let a real edit through as "unchanged" — and the builder would then drop
 * it from the PUT in silence (#1372's failure, here). A variation axis gets the
 * importer's looser spelling rule ON TOP of this one (`mesmoValorDeEixo`).
 */
export function mesmoValorDeAtributoMl(
  enviado: ValorAtributoMl,
  atual: ValorAtributoMl | undefined,
): boolean {
  const idEnviado = vazioParaNull(enviado.value_id);
  const idAtual = vazioParaNull(atual?.value_id);
  if (idEnviado != null && idAtual != null) return idEnviado === idAtual;
  const nomeEnviado = dobrarNomeDeValorMl(enviado.value_name);
  const nomeAtual = dobrarNomeDeValorMl(atual?.value_name);
  if (nomeEnviado == null || nomeAtual == null) {
    // No pair of names to establish equivalence: equal only when NEITHER side
    // holds anything at all — an id alone on one side is a value, not a blank.
    return nomeEnviado == null && nomeAtual == null && idEnviado == null && idAtual == null;
  }
  return nomeEnviado === nomeAtual;
}

/** Trim, inner-whitespace collapse and pt-BR lower-casing; blank ⇒ null. */
export function dobrarNomeDeValorMl(v: string | null | undefined): string | null {
  const t = vazioParaNull(v);
  return t == null ? null : t.replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

/** A value as an operator reads it, or null when there is none. */
export function textoDoValorMl(v: ValorAtributoMl | undefined): string | null {
  if (v == null) return null;
  const nome = vazioParaNull(v.value_name);
  const id = vazioParaNull(v.value_id);
  // ML's "does not apply" — what the editor's N/A sends as an id with no name.
  if (nome == null && id === '-1') return 'N/A';
  if (nome != null && id != null) return `${nome} (id ${id})`;
  return nome ?? (id != null ? `id ${id}` : null);
}

function vazioParaNull(v: string | null | undefined): string | null {
  if (v == null) return null;
  const t = v.trim();
  return t === '' ? null : t;
}
