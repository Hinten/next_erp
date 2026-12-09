import { emPiscinaOrdenada, type MigrationContext } from '../runner';

/**
 * The `--apply` leg every `integracoesComProduto` anchor census shares: run the plan's guarded,
 * read-derived adds, settle every add already started on the first failure, and log each one in
 * plan order. Shared by the Loja Integrada census (`2026-11-li-integracoes-com-produto`), the
 * Shopee census (`2026-12-shopee-integracoes-com-produto`) and the Amazon census
 * (`2026-12-amazon-integracoes-com-produto`), so there is one copy of the abort semantics the
 * runbooks describe.
 *
 * The census decides nothing here. Each binds its own add: the core's `adicionarContaSeViva`
 * (`@delfrance/data/admin/produtos`) with that channel's survivor read, so the add confirms a gap
 * only while a link of that conta still counts, inside the core's own transaction. A `false` from
 * it (the link stopped counting, or the produto is gone) is a `divergente` row, never a change.
 *
 * ## The contract
 *
 * - Produtos run `concorrencia` at a time; one produto's contas run in sequence, so no attempt
 *   contends with its own sibling.
 * - The first add that throws stops the run: no worker starts another add after it, not even the
 *   next conta of a produto already in flight, and the pool hands out no new produto. Every add
 *   that started settles first.
 * - Then every started add is logged, in PLAN order (not completion order): `aplicado` (a
 *   `change`, field `aplicado`), `divergente` or `falhou` (a `skip`). A `falhou` add may or may not
 *   have committed (a deadline can expire after the commit landed); the next dry run says which.
 * - Each `aplicado` is reported to the runner (`registrarCommitExterno(1)`): the core writes in its
 *   own transaction, outside the runner's `BatchWriter`, and the runner's closing `writes` figure
 *   and an `aborted` record's `committedWrites` must equal `adicionados=`.
 * - On a failure it prints `ABORTADO adicionados=… divergentes=… falharam=… nao-tentados=…` and
 *   rethrows the FIRST failure unchanged (no `catch`, root `CLAUDE.md` rule 6).
 */

/** One guarded add of the plan: a conta onto a produto. */
export interface AdicaoNaAncora {
  readonly produtoId: string;
  readonly contaId: string;
}

/**
 * The census's bound add. `true`: the union committed. `false`: the core declined (no counting
 * link survived, or the produto is gone). A throw aborts the run.
 *
 * ⚠️ Read the census's dependencies at CALL time inside it, never a function taken from them at
 * bind time, so a test that swaps a dependency sees every call.
 */
export type AdicionarNaAncora = (produtoId: string, contaId: string) => Promise<boolean>;

export interface ResultadoDaAplicacao {
  readonly adicionados: number;
  readonly divergentes: number;
  /** Distinct produtos with at least one `aplicado` add. */
  readonly produtos: number;
}

/** How one add of the plan ended. `falhou`: the add threw, so it may or may not have committed. */
type Desfecho = 'aplicado' | 'divergente' | 'falhou';

function log(message: string): void {
  // eslint-disable-next-line no-console -- operator-facing run output
  console.log(message);
}

/** Run the plan's adds. See the module header for the contract. */
export async function aplicarAdicoesNaAncora(
  ctx: MigrationContext,
  nomeDoCenso: string,
  plano: readonly AdicaoNaAncora[],
  adicionar: AdicionarNaAncora,
  concorrencia: number,
): Promise<ResultadoDaAplicacao> {
  const porProduto = new Map<string, string[]>();
  for (const { produtoId, contaId } of plano) {
    const contas = porProduto.get(produtoId);
    if (contas) contas.push(contaId);
    else porProduto.set(produtoId, [contaId]);
  }
  const entradas = [...porProduto.entries()];
  /** Per produto (input order): each add that STARTED, and how it ended. */
  const desfechos: Array<Array<{ contaId: string; desfecho: Desfecho }>> = entradas.map(() => []);
  // Set by the first add that throws: no worker starts another add after it, not even the next
  // conta of a produto already in flight. The pool itself stops handing out new produtos.
  let parar = false;

  const { primeiraFalha } = await emPiscinaOrdenada(
    entradas,
    concorrencia,
    async ([produtoId, contas], indice) => {
      for (const contaId of contas) {
        if (parar) return;
        let concluiu = false;
        try {
          const ok = await adicionar(produtoId, contaId);
          desfechos[indice]!.push({ contaId, desfecho: ok ? 'aplicado' : 'divergente' });
          concluiu = true;
        } finally {
          // No handler: the rejection reaches the pool as is; this only records it and stops.
          if (!concluiu) {
            parar = true;
            desfechos[indice]!.push({ contaId, desfecho: 'falhou' });
          }
        }
      }
    },
  );

  // Every started add has settled. Log them in plan order, then rethrow the first fault.
  let adicionados = 0;
  let divergentes = 0;
  let falharam = 0;
  const produtosAlterados = new Set<string>();
  entradas.forEach(([produtoId], indice) => {
    const caminho = `produtos/${produtoId}`;
    for (const { contaId, desfecho } of desfechos[indice]!) {
      if (desfecho === 'aplicado') {
        adicionados += 1;
        // The guarded add committed in its own transaction, outside the shared writer.
        ctx.writer.registrarCommitExterno(1);
        produtosAlterados.add(produtoId);
        ctx.sink.change(caminho, 'aplicado', null, contaId);
      } else if (desfecho === 'divergente') {
        divergentes += 1;
        ctx.sink.skip(caminho, 'integracoesComProduto', contaId, 'divergente');
      } else {
        falharam += 1;
        ctx.sink.skip(caminho, 'integracoesComProduto', contaId, 'falhou');
      }
    }
  });

  if (primeiraFalha !== undefined) {
    const naoTentados = plano.length - adicionados - divergentes - falharam;
    log(
      `[${nomeDoCenso}] ABORTADO adicionados=${adicionados} divergentes=${divergentes} ` +
        `falharam=${falharam} nao-tentados=${naoTentados}. Cada add iniciado terminou e tem sua ` +
        'linha no JSONL ("falhou" pode ou não ter gravado). É idempotente: rode o dry-run e ' +
        'depois o --apply de novo.',
    );
    throw primeiraFalha.reason;
  }
  return { adicionados, divergentes, produtos: produtosAlterados.size };
}
