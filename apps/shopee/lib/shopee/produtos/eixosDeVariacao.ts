/**
 * Do a Shopee listing and an ERP family vary over the SAME axes, and which axis
 * may be ignored when they do not? PURE: no Firestore, no wire call, no clock.
 *
 * An AXIS is a `grupoDeVariacoes` (size, colour); a combination is one
 * `variacoesUid`. The exact rungs of `resolverFilhosDaListagem` need equal axes,
 * so a listing sold by size alone never matched an ERP family that also carries
 * its one colour: every model missed, and the import minted a DUPLICATE child
 * per model beside the real ones.
 *
 * ## ⚠️ The fold's SCOPE (root CLAUDE.md, #1372)
 *
 * An axis is ignored only when ONE side has it and it holds ONE option across
 * that whole side: it tells no two variations apart, so dropping it loses
 * nothing.
 *
 * - EQUAL: `{P}` ≡ `{P, Verde}` when the whole family is Verde, in both
 *   directions (the colour missing on Shopee, or missing in the ERP).
 * - DISTINCT: `{P}` vs `{P, Verde}` when the family also holds Azul (the listing
 *   cannot say which one it sells); `{P, Azul}` vs `{P, Verde}` (the axis is on
 *   both sides, so it is compared); a listing and a family that EACH hold an axis
 *   the other lacks, even at one option each (they may be the same colour axis
 *   under two grupos, holding two different colours); no axis in common at all.
 *
 * ## A family that is uneven INSIDE
 *
 * {@link compararEixos} pools a whole side, so `{P, Verde}` + `{M}` has the same
 * axes as `{P, Verde}` + `{M, Verde}` and the exact rung misses `{M, Verde}`.
 * {@link umaCombinacaoContemAOutra} is what tells that miss from a new variation.
 * It only ever REFUSES, never links: `{M}` may be a green M or one nobody filled in.
 *
 * The pairs and near-misses are pinned in `eixosDeVariacao.test.ts`.
 */
import { parseFakePath, sameCombo } from '@delfrance/schemas';

type Combinacao = readonly string[];

/** What the two axis sets allow. */
export type ComparacaoDeEixos =
  /** The same axes: only an exact combination may match. */
  | { readonly tipo: 'iguais' }
  /** One side holds single-option axes the other lacks: compare without them. */
  | { readonly tipo: 'dispensa'; readonly eixos: ReadonlySet<string> }
  /** Nothing safe to compare: no variation may be matched, nor created. */
  | { readonly tipo: 'incompativeis' };

const INCOMPATIVEIS: ComparacaoDeEixos = { tipo: 'incompativeis' };

/** Axis (grupo id) → the options these combinations use; `null` ⇒ one uid is unreadable. */
function opcoesPorEixo(
  combinacoes: readonly Combinacao[],
): ReadonlyMap<string, ReadonlySet<string>> | null {
  const eixos = new Map<string, Set<string>>();
  for (const uid of combinacoes.flat()) {
    const lido = parseFakePath(uid);
    if (lido === null) return null;
    const opcoes = eixos.get(lido.grupoId) ?? new Set<string>();
    opcoes.add(lido.varianteId);
    eixos.set(lido.grupoId, opcoes);
  }
  return eixos;
}

/** Compare the axes of a WHOLE listing with those of a WHOLE family. */
export function compararEixos(
  anuncio: readonly Combinacao[],
  familia: readonly Combinacao[],
): ComparacaoDeEixos {
  const doAnuncio = opcoesPorEixo(anuncio);
  const daFamilia = opcoesPorEixo(familia);
  if (doAnuncio === null || daFamilia === null) return INCOMPATIVEIS;

  const soNoAnuncio = [...doAnuncio].filter(([eixo]) => !daFamilia.has(eixo));
  const soNaFamilia = [...daFamilia].filter(([eixo]) => !doAnuncio.has(eixo));
  if (soNoAnuncio.length === doAnuncio.size) return INCOMPATIVEIS; // nothing in common
  if (soNoAnuncio.length > 0 && soNaFamilia.length > 0) return INCOMPATIVEIS;

  const sobrando = [...soNoAnuncio, ...soNaFamilia];
  if (sobrando.length === 0) return { tipo: 'iguais' };
  if (sobrando.some(([, opcoes]) => opcoes.size > 1)) return INCOMPATIVEIS;
  return { tipo: 'dispensa', eixos: new Set(sobrando.map(([eixo]) => eixo)) };
}

/** `sameCombo` over what is left of both combinations without the ignored axes. */
export function mesmaCombinacaoSemEixos(
  a: Combinacao,
  b: Combinacao,
  eixos: ReadonlySet<string>,
): boolean {
  const sem = (uids: Combinacao): string[] =>
    uids.filter((uid) => !eixos.has(parseFakePath(uid)?.grupoId ?? ''));
  const restoA = sem(a);
  return restoA.length > 0 && sameCombo(restoA, sem(b));
}

/** Is one combination the other with options MISSING? Equal ones, and an empty one, are not. */
export function umaCombinacaoContemAOutra(a: Combinacao, b: Combinacao): boolean {
  if (a.length === b.length) return false;
  const [menor, maior] = a.length < b.length ? [a, b] : [b, a];
  return menor.length > 0 && menor.every((uid) => maior.some((outro) => sameCombo([uid], [outro])));
}
