import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO, INTEGRACAO_TIPO_LABELS, type IntegracaoTipo } from '@delfrance/schemas';

import { PROVIDERS as PROVIDERS_ANUNCIO_STATUS } from '../anuncioStatus/registry';
import { PROVIDERS as PROVIDERS_ESTOQUE } from '../estoque/registry';
import { PROVIDERS as PROVIDERS_PRECO } from '../preco/registry';
import { type AcaoCanal, capsPermitem, vereditoCanal } from './suporteCanal';

/**
 * The drift test — what makes `MARKETPLACE_TIPO_CAPS` load-bearing rather than
 * decorative (#1430).
 *
 * The table and the registries answer two different questions: *"can the
 * provider do this, and did we build the channel?"* versus *"does this screen
 * have a provider row?"*. Nothing forces them to agree, and both directions of
 * disagreement are silent:
 *
 *  - a provider registered for a channel the table says cannot do it — the
 *    screen offers an action that will 4xx, and the table lies to whoever reads
 *    it next;
 *  - a caps row saying `'sim'` + `implementado` with no provider — the verdict
 *    says supported, then `resolve*` hands back the placeholder, so the operator
 *    is told the run happened and it did not.
 *
 * ⚠️ If a future channel legitimately sits in the middle (backend shipped, this
 * screen not wired yet), the fix is to SAY SO here with a named exception and a
 * comment — not to delete the assertion. The second arm above is exactly the
 * `'canal-sem-provider'` verdict, which exists so that state is at least
 * reported honestly at runtime. Shopee went the other way round — provider rows
 * in step 21 (#1529) ahead of its caps flip in step 22 (#1530) — behind a
 * one-member exception set that pinned the middle state and was deleted with the
 * flip; `git log -S LINHAS_ANTES_DO_FLIP` shows the shape. Loja Integrada's and
 * Amazon's stock and price rows (each channel's own master plan step 12 or 13 →
 * step 22) and Loja Integrada's pause row (its step 11 → step 22) sit in that
 * middle state now, listed under the same name below.
 */

const REGISTRIES: ReadonlyArray<readonly [AcaoCanal, Partial<Record<IntegracaoTipo, unknown>>]> = [
  ['estoque', PROVIDERS_ESTOQUE],
  ['preco', PROVIDERS_PRECO],
  ['anuncioStatus', PROVIDERS_ANUNCIO_STATUS],
];

const TODOS_OS_TIPOS = Object.values(INTEGRACAO_TIPO);

/**
 * ⚠️ THE NAMED EXCEPTIONS — every rows-first (action, tipo) pair: a provider row
 * registered while its channel's caps row still says `implementado: false`.
 * Today that is the STOCK row of Loja Integrada and of Amazon (each channel's
 * master plan step 12 → step 22), the PRICE row of both (each channel's step
 * 13 → step 22) and the PAUSE row of Loja Integrada (its step 11 → step 22).
 *
 * For each pair the assertion below would compare `false` (caps) with `true` (a
 * provider) — the FIRST bullet above. It is safe, as Shopee's was, for one
 * structural reason: `vereditoCanal` answers `canal-nao-implementado` BEFORE it
 * consults any provider map, so the dialog's warning, the run's `suportado` and
 * the registry's `resolve*Provider` all still report that channel as not built.
 * The row is unreachable, not offered — with TWO deliberate exceptions, one per
 * flow: `PRECO_LIBERADO_ANTES_DO_FLIP` (`preco/registry.ts`, the owner's decisions
 * of 2026-12-21 and 2026-12-23) opens `suportePrecoDoCanal` for (preco, Loja
 * Integrada) and (preco, Amazon), and `ESTOQUE_LIBERADO_ANTES_DO_FLIP`
 * (`estoque/registry.ts`, 2026-12-23) opens `suporteEstoqueDoCanal` for the same two
 * channels, while their caps rows stay `false`. This test reads the caps through
 * `vereditoCanal` directly, so those pairs stay pinned here all the same.
 * The middle state is pinned per pair below, so a flip turns its own pair red.
 *
 * Keyed by the PAIR, never by the tipo: Amazon's other action (its pause row)
 * must keep passing the equality loop until its own row lands.
 *
 * ⚠️ Each pair's step-22 flip removes ONLY its own row here and its own pair from
 * the two pins below (the "exactly" list and the anti-vacuity list). It never
 * deletes this list, the `continue` or the tests while another pair remains; the
 * flip that removes the LAST pair deletes them all. A new rows-first pair is a
 * deliberate edit of this list AND both pins, never an append alone.
 */
const LINHAS_ANTES_DO_FLIP: ReadonlyArray<readonly [AcaoCanal, IntegracaoTipo]> = [
  ['estoque', INTEGRACAO_TIPO.lojaIntegrada],
  ['estoque', INTEGRACAO_TIPO.amazon],
  ['preco', INTEGRACAO_TIPO.amazon],
  ['preco', INTEGRACAO_TIPO.lojaIntegrada],
  ['anuncioStatus', INTEGRACAO_TIPO.lojaIntegrada],
];

const ehExcecao = (acao: AcaoCanal, tipo: IntegracaoTipo): boolean =>
  LINHAS_ANTES_DO_FLIP.some(([a, t]) => a === acao && t === tipo);

function registroDa(acao: AcaoCanal): Partial<Record<IntegracaoTipo, unknown>> {
  const achado = REGISTRIES.find(([a]) => a === acao);
  if (achado === undefined) throw new Error(`no registry for the action ${acao}`);
  return achado[1];
}

describe('the caps table and the apps/web registries agree', () => {
  it.each(REGISTRIES)('%s', (acao, providers) => {
    for (const tipo of TODOS_OS_TIPOS) {
      if (ehExcecao(acao, tipo)) continue; // pinned exactly below
      expect(
        capsPermitem(acao, tipo),
        `tipo ${String(tipo)}: MARKETPLACE_TIPO_CAPS and the ${acao} registry disagree`,
      ).toBe(providers[tipo] !== undefined);
    }
  });

  it.each(REGISTRIES)(
    '%s: Shopee is supported — caps implemented AND a provider row',
    (acao, providers) => {
      // The deleted middle-state pin, inverted: the same call that answered
      // `canal-nao-implementado` through step 21 now answers supported, which is
      // what lets a /produtos selection reach a Shopee conta at all.
      expect(providers[INTEGRACAO_TIPO.shopee], 'the Shopee provider row').toBeDefined();
      expect(vereditoCanal(acao, INTEGRACAO_TIPO.shopee, providers)).toEqual({ suportado: true });
    },
  );

  it.each(
    LINHAS_ANTES_DO_FLIP.map(([acao, tipo]) => [acao, INTEGRACAO_TIPO_LABELS[tipo], tipo] as const),
  )(
    '%s: %s holds the rows-first middle state — remove this pair at its step-22 flip',
    (acao, _rotulo, tipo) => {
      const providers = registroDa(acao);
      expect(providers[tipo], `the ${acao} provider row`).toBeDefined();
      expect(vereditoCanal(acao, tipo, providers)).toEqual({
        suportado: false,
        motivo: 'canal-nao-implementado',
      });
    },
  );

  it('the named exceptions are exactly (estoque, Loja Integrada), (estoque, Amazon), (preco, Amazon), (preco, Loja Integrada) and (anuncioStatus, Loja Integrada)', () => {
    expect([...LINHAS_ANTES_DO_FLIP]).toEqual([
      ['estoque', INTEGRACAO_TIPO.lojaIntegrada],
      ['estoque', INTEGRACAO_TIPO.amazon],
      ['preco', INTEGRACAO_TIPO.amazon],
      ['preco', INTEGRACAO_TIPO.lojaIntegrada],
      ['anuncioStatus', INTEGRACAO_TIPO.lojaIntegrada],
    ]);
  });

  it.each(REGISTRIES)(
    '%s: the exceptions skip nothing but their own pairs — the other rows of those channels stay compared',
    (acao) => {
      // Anti-vacuity for the `continue`: keying it by tipo alone would silently
      // skip Amazon's pause row too.
      // The pairs are written out again rather than read from the list, so the
      // expectation cannot move together with the thing it checks.
      const pares: ReadonlyArray<readonly [AcaoCanal, IntegracaoTipo]> = [
        ['estoque', INTEGRACAO_TIPO.lojaIntegrada],
        ['estoque', INTEGRACAO_TIPO.amazon],
        ['preco', INTEGRACAO_TIPO.amazon],
        ['preco', INTEGRACAO_TIPO.lojaIntegrada],
        ['anuncioStatus', INTEGRACAO_TIPO.lojaIntegrada],
      ];
      for (const tipo of TODOS_OS_TIPOS) {
        expect(ehExcecao(acao, tipo), `tipo ${String(tipo)}`).toBe(
          pares.some(([a, t]) => a === acao && t === tipo),
        );
      }
    },
  );

  it('is comparing against registries that really have a provider', () => {
    // Guards the assertion above from passing vacuously if every row were empty
    // on both sides — `false === false` for eight tipos proves nothing.
    for (const [acao, providers] of REGISTRIES) {
      expect(providers[INTEGRACAO_TIPO.mercadoLivre], acao).toBeDefined();
      expect(capsPermitem(acao, INTEGRACAO_TIPO.mercadoLivre), acao).toBe(true);
    }
  });
});
