import { describe, expect, it } from 'vitest';

import { lerPrecosPorIdLi } from '@delfrance/integrations-loja-integrada';

import { criarAgendadorPrecoLiDoAmbiente } from './agendadorPreco';
import { depsDeReconcileEstoqueLi } from './depsReconcileEstoque';

/**
 * The daily reconcile slice's runtime binding (step 13, PR 13-f2): the nightly price arm's by-id
 * store read (`li-preco`) calls the reader the deps carry, and the deps type keeps it OPTIONAL (the
 * harnesses built before it never bind it). So nothing but this test says production binds it: a
 * binding dropped here would deploy fine and make every nightly read no price from the store, with
 * ONE WARNING per run as the only trace. Pinned by IDENTITY to the package's own function — never a
 * wrapper, never a copy. Nothing is mocked: building the deps calls nothing.
 *
 * Since PR 13-f3 the same holds for the price queue phase's producer root (`agendadorPreco`): the
 * type keeps it optional, and a binding dropped here would make every nightly price batch fail as
 * a coding bug, contained per conta — so it is pinned by identity to the root itself.
 */
describe('depsDeReconcileEstoqueLi', () => {
  const deps = depsDeReconcileEstoqueLi({ tentativa: 0, idTarefa: null, inicioMs: 1_000 });

  it('binds the package by-id price reader itself (the nightly li-preco read)', () => {
    expect(deps.lerPrecosPorIdLi).toBe(lerPrecosPorIdLi);
  });

  it('binds the price-queue producer root itself (the nightly fila-preco sends), never building it', () => {
    expect(deps.agendadorPreco).toBe(criarAgendadorPrecoLiDoAmbiente);
  });

  it('hands the registro through as given (the binding did not move the slice fields)', () => {
    expect(deps.tentativa).toBe(0);
    expect(deps.idTarefa).toBeNull();
    expect(deps.inicioMs).toBe(1_000);
  });
});
