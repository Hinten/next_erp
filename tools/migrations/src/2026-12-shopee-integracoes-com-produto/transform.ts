import {
  INTEGRACAO_TIPO,
  anuncioShopeeVivo,
  contaDoLinkShopee,
  contaIdFromRef,
} from '@delfrance/schemas';

/**
 * Pure decisions for the Shopee anchor census (#1910): which produtos holding a live `prodshopee`
 * listing are missing that listing's conta from `produtos.integracoesComProduto`. No Firestore
 * here; the I/O is `migrate.ts`. Runbook: `tools/migrations/shopee-integracoes-com-produto.README.md`.
 *
 * ## Why the anchor can be missing a conta
 *
 * The array is the pre-filter Shopee's stock and price discovery opens with
 * (`paiId == null AND integracoesComProduto array-contains <conta>`,
 * `apps/shopee/lib/shopee/estoque/descobertaEstoque.ts`), and the web's manual pushes call a
 * Shopee conta only when a selected produto's array names it
 * (`apps/web/lib/marketplace/push/run.ts`). So a conta missing from it is a SILENT stock and price
 * outage: the produto is never selected and nothing logs a reason. The link trigger
 * (`onProdutoShopeeLinkChanged`) keeps the array in step with the link docs from the day it is
 * deployed, but a Firestore import fires no triggers, so after the production data moves nothing
 * derives it on arrival. The legacy app recomputed it on every save and is PROBABLY complete; this
 * census proves it, and the `--apply` leg adds what is missing.
 *
 * ## The rule, and where each half comes from
 *
 * A conta belongs on the produto **whose own subcollection holds the link**. It never hops to a
 * parent or a child: the trigger's rule. A link counts when `anuncioShopeeVivo` says so (a
 * positive numeric `item_id`, and an `estadoAnuncio` other than `removido`, absent and `null`
 * included), and its conta is `contaDoLinkShopee` (`contaProdutoShopeeOuterRef`, both stored ref
 * forms and a leading slash read the same conta). Both are imported from `@delfrance/schemas`: the
 * SAME two readers the trigger plans with and the shared survivor read
 * (`sobrevivemAnunciosDoProduto`) re-checks inside the core's guarded add. One copy of each rule,
 * so a gap this file reports is a gap that add confirms, and a re-run converges. `variashopee`
 * links are never read: a child link never exists without its parent link of the same conta, so
 * the trigger has no variação twin either.
 *
 * ## The conta filter
 *
 * A gap (`shopee-ausente`), and so an add, names a conta only when the link's conta reads as an
 * existing `integracao` doc of the Shopee `tipo` (strict `===` on the stored number). Every other
 * reading is its own ungated class, so nothing is dropped without a row. ⚠️ The tipo check is
 * load-bearing: an id of another tipo added here would be removed by that channel's own
 * reconcile, and the two scripts would flip the array back and forth.
 *
 * ## No fold on the stored side
 *
 * Membership is `Array.isArray(stored) && stored.includes(contaId)`: the exact `array-contains` the
 * sweeps run. So `' C1'` and `'integracao/C1'` in the array do NOT hold `C1`, and the produto is
 * reported `shopee-ausente`. The path-shaped entry is ALSO reported (`entrada-em-forma-de-caminho`):
 * inert for every sweep, and left in place, because this census never removes an id.
 *
 * ## The gate
 *
 * `shopee-ausente + shopee-campo-invalido = 0`, printed beside the counts that prove it was
 * evaluated (`contas-shopee`, `anuncios-vivos`). Zero of either is a REFUSAL
 * ({@link MotivoDeRecusa}), never a `0 0`: on the wrong project, the wrong database or an
 * incomplete import every count reads zero. Every other class prints a count and gates nothing.
 *
 * ## Two report-only classes about families
 *
 * - `shopee-vinculo-em-filho`: a live link held by a produto that has a `paiId`. The sweeps'
 *   `paiId == null` pre-filter never selects it, whatever its array says. The add still applies
 *   (the trigger's rule), and a person decides about the link.
 * - `shopee-filho-sem-conta` (read 4, optional): a child of a ROOT holding a live link, whose own
 *   array lacks that conta. The legacy app stamped children too; this app's trigger stamps the
 *   anchor alone, so selecting ONLY such a child in `/produtos` dispatches nothing (the known limit
 *   in `apps/web/lib/marketplace/push/README.md`). It measures that limit; it is never applied.
 */

/* -------------------------------------------------------------------------- */
/*                                   Inputs                                    */
/* -------------------------------------------------------------------------- */

/** One `integracao` doc, read masked to `tipo`. */
export interface ContaLida {
  readonly id: string;
  readonly tipo: unknown;
}

/** One link doc: its full document path and its (masked) stored fields. */
export interface VinculoLido {
  readonly caminho: string;
  readonly dados: Record<string, unknown>;
}

/** One produto point read, masked to `integracoesComProduto` + `paiId`. */
export interface ProdutoLido {
  readonly existe: boolean;
  /** The stored field as read: `undefined` when absent. */
  readonly integracoesComProduto: unknown;
  readonly paiId: unknown;
}

/** One child of a root, read masked to `integracoesComProduto` (read 4). */
export interface FilhoLido {
  readonly id: string;
  /** The stored field as read: `undefined` when absent. */
  readonly integracoesComProduto: unknown;
}

export interface EntradaDoCenso {
  readonly contas: readonly ContaLida[];
  /** Every `prodshopee` doc the walk returned. */
  readonly vinculos: readonly VinculoLido[];
  /** Produto id → its point read, for every id {@link produtosDosVinculos} named. */
  readonly produtos: ReadonlyMap<string, ProdutoLido>;
  /**
   * Root id → its children, for every id of {@link ResultadoDoCenso.raizesComAnuncioVivo}; `null`
   * when read 4 was not run (then `shopee-filho-sem-conta` is not evaluated, never zero).
   */
  readonly filhos: ReadonlyMap<string, readonly FilhoLido[]> | null;
}

/* -------------------------------------------------------------------------- */
/*                                  Outputs                                    */
/* -------------------------------------------------------------------------- */

/** Every finding the census can report. */
export const CLASSE = {
  shopeeAusente: 'shopee-ausente',
  shopeeCampoInvalido: 'shopee-campo-invalido',
  shopeeContaInexistente: 'shopee-conta-inexistente',
  shopeeContaDeOutroTipo: 'shopee-conta-de-outro-tipo',
  shopeeContaIlegivel: 'shopee-conta-ilegivel',
  shopeeProdutoAusente: 'shopee-produto-ausente',
  shopeeCaminhoInesperado: 'shopee-caminho-inesperado',
  shopeeVinculoEmFilho: 'shopee-vinculo-em-filho',
  shopeeFilhoSemConta: 'shopee-filho-sem-conta',
  entradaEmFormaDeCaminho: 'entrada-em-forma-de-caminho',
} as const;
export type Classe = (typeof CLASSE)[keyof typeof CLASSE];

/** Which thing a finding is about: a Shopee link, or the array itself. */
export type Canal = 'shopee' | 'ancora';

export interface Achado {
  readonly classe: Classe;
  readonly canal: Canal;
  /** A produto path (`produtos/<id>`) or a link doc path. */
  readonly caminho: string;
  /** The JSONL row's `field`. */
  readonly campo: string;
  /** The conta id the finding is about, or `null` when no conta reads. */
  readonly contaId: string | null;
  /** The JSONL row's value: stored fields only, never a name. */
  readonly valor: unknown;
}

/** One guarded add the `--apply` leg runs: a Shopee conta onto a produto. */
export interface Adicao {
  readonly produtoId: string;
  readonly contaId: string;
}

/** Why the census refuses to report a gate at all. */
export type MotivoDeRecusa = 'sem-contas-shopee' | 'sem-anuncios-vivos';

export interface Gate {
  readonly ausente: number;
  readonly campoInvalido: number;
  /** Existing `integracao` docs of the Shopee tipo. */
  readonly contasShopee: number;
  /**
   * Live links of a Shopee conta, at a well-formed path, under a produto that exists: the links
   * the gate actually judged against an array.
   */
  readonly anunciosVivos: number;
  /** Existing produtos holding at least one `prodshopee` doc. */
  readonly produtos: number;
  /** Shown as a WARNING beside the gate: a bulk count here is links of a re-created conta. */
  readonly contaInexistente: number;
  readonly recusa: MotivoDeRecusa | null;
}

export interface ResultadoDoCenso {
  /** Sorted by path, then conta, then class: two runs over the same data are identical. */
  readonly achados: readonly Achado[];
  /** The `shopee-ausente` pairs, sorted by produto then conta. Shopee contas only. */
  readonly plano: readonly Adicao[];
  readonly gate: Gate;
  /** Every Shopee conta, sorted, with its {@link Gate.anunciosVivos} share. */
  readonly anunciosVivosPorConta: ReadonlyArray<readonly [string, number]>;
  /** Existing ROOT produtos holding a live link of a Shopee conta, sorted: what read 4 reads. */
  readonly raizesComAnuncioVivo: readonly string[];
}

/* -------------------------------------------------------------------------- */
/*                                  Readers                                    */
/* -------------------------------------------------------------------------- */

/** The produto collection and the Shopee link leaf. */
const PRODUTOS = 'produtos';
const GRUPO_SHOPEE = 'prodshopee';

/**
 * The produto a `prodshopee` link doc belongs to, from its path, or `null`.
 *
 * Exactly `produtos/<id>/prodshopee/<doc>`, the only place a link lives. A nested path (the leaf
 * under some other subcollection) or a foreign root is `shopee-caminho-inesperado`, never guessed
 * at.
 */
export function produtoDoCaminhoShopee(caminho: string): string | null {
  const segs = caminho.split('/');
  if (segs.length !== 4) return null;
  const [raiz, produtoId, folha, docId] = segs;
  if (raiz !== PRODUTOS || folha !== GRUPO_SHOPEE) return null;
  if (!produtoId || !docId) return null;
  return produtoId;
}

/** Every produto id the walked links name, unique and sorted: what read 3 point-reads. */
export function produtosDosVinculos(vinculos: readonly VinculoLido[]): string[] {
  const ids = new Set<string>();
  for (const v of vinculos) {
    const id = produtoDoCaminhoShopee(v.caminho);
    if (id !== null) ids.add(id);
  }
  return [...ids].sort(comparar);
}

/** The Shopee contas, sorted. Empty ⇒ the census refuses (`sem-contas-shopee`). */
export function contasShopee(contas: readonly ContaLida[]): string[] {
  return contas
    .filter((c) => c.tipo === INTEGRACAO_TIPO.shopee)
    .map((c) => c.id)
    .sort(comparar);
}

/** Only a non-empty string other than the produto's own id names a parent. */
function raizDe(paiId: unknown, produtoId: string): string | null {
  return typeof paiId === 'string' && paiId !== '' && paiId !== produtoId ? paiId : null;
}

/** Codepoint order, never locale order: the output must not depend on the machine. */
function comparar(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Does the stored array hold this conta id, exactly as `array-contains` would? */
function arrayContem(armazenado: unknown, contaId: string): boolean {
  return Array.isArray(armazenado) && armazenado.includes(contaId);
}

/** Absent, `null` or an array: the shapes an `arrayUnion` adds to without overwriting. */
function campoAceitaUniao(armazenado: unknown): boolean {
  return armazenado === undefined || armazenado === null || Array.isArray(armazenado);
}

/* -------------------------------------------------------------------------- */
/*                                The census                                   */
/* -------------------------------------------------------------------------- */

/** How a live link's conta reads against the conta map. */
type VereditoDaConta =
  | { readonly tipo: 'valida'; readonly contaId: string }
  | { readonly tipo: 'ilegivel' }
  | { readonly tipo: 'inexistente'; readonly contaId: string }
  | { readonly tipo: 'outro-tipo'; readonly contaId: string; readonly tipoDaConta: unknown };

function julgarConta(
  contaId: string | null,
  contas: ReadonlyMap<string, unknown>,
): VereditoDaConta {
  if (contaId === null) return { tipo: 'ilegivel' };
  if (!contas.has(contaId)) return { tipo: 'inexistente', contaId };
  const tipoDaConta = contas.get(contaId);
  if (tipoDaConta !== INTEGRACAO_TIPO.shopee) return { tipo: 'outro-tipo', contaId, tipoDaConta };
  return { tipo: 'valida', contaId };
}

/** Collects findings, one per (class, path, conta), and sorts them once at the end. */
class Coletor {
  private readonly porChave = new Map<string, Achado>();

  add(achado: Achado): void {
    const chave = [achado.classe, achado.caminho, achado.contaId ?? ''].join('\u0000');
    if (!this.porChave.has(chave)) this.porChave.set(chave, achado);
  }

  ordenados(): Achado[] {
    return [...this.porChave.values()].sort(
      (a, b) =>
        comparar(a.caminho, b.caminho) ||
        comparar(a.contaId ?? '', b.contaId ?? '') ||
        comparar(a.classe, b.classe),
    );
  }
}

/** The stored link fields a finding's value carries: exactly the masked ones. */
function valorDoVinculo(dados: Record<string, unknown>): Record<string, unknown> {
  return {
    contaProdutoShopeeOuterRef: dados.contaProdutoShopeeOuterRef ?? null,
    item_id: dados.item_id ?? null,
    estadoAnuncio: dados.estadoAnuncio ?? null,
  };
}

/** The refusal for a corpus that cannot be judged, or `null`. */
export function motivoDeRecusa(
  contasShopeeN: number,
  anunciosVivos: number,
): MotivoDeRecusa | null {
  if (contasShopeeN === 0) return 'sem-contas-shopee';
  if (anunciosVivos === 0) return 'sem-anuncios-vivos';
  return null;
}

/** The first refusal, decidable from the contas alone, before the walk is paid for. */
export function recusaSemContasShopee(contas: readonly ContaLida[]): MotivoDeRecusa | null {
  return contasShopee(contas).length === 0 ? 'sem-contas-shopee' : null;
}

/** Does the gate pass? Only with `0 0`, and only when it was evaluated at all. */
export function gatePassa(gate: Gate): boolean {
  return gate.recusa === null && gate.ausente === 0 && gate.campoInvalido === 0;
}

/** The census over one corpus. Pure and total. */
export function censar(entrada: EntradaDoCenso): ResultadoDoCenso {
  const contas = new Map(entrada.contas.map((c) => [c.id, c.tipo] as const));
  const contasDoCanal = contasShopee(entrada.contas);
  const achados = new Coletor();

  /** produto id → Shopee conta ids it holds a live link of. */
  const contasDoProduto = new Map<string, Set<string>>();
  const anunciosPorConta = new Map<string, number>(contasDoCanal.map((c) => [c, 0] as const));
  let anunciosVivos = 0;
  let contaInexistente = 0;

  /* -- 1. Every walked link ------------------------------------------------- */
  for (const v of entrada.vinculos) {
    const produtoId = produtoDoCaminhoShopee(v.caminho);
    if (produtoId === null) {
      achados.add({
        classe: CLASSE.shopeeCaminhoInesperado,
        canal: 'shopee',
        caminho: v.caminho,
        campo: 'caminho',
        contaId: contaDoLinkShopee(v.dados),
        valor: valorDoVinculo(v.dados),
      });
      continue;
    }
    if (entrada.produtos.get(produtoId)?.existe !== true) {
      achados.add({
        classe: CLASSE.shopeeProdutoAusente,
        canal: 'shopee',
        caminho: v.caminho,
        campo: 'produto',
        contaId: contaDoLinkShopee(v.dados),
        valor: valorDoVinculo(v.dados),
      });
      continue;
    }

    if (!anuncioShopeeVivo(v.dados)) continue;

    const conta = julgarConta(contaDoLinkShopee(v.dados), contas);
    switch (conta.tipo) {
      case 'ilegivel':
        achados.add({
          classe: CLASSE.shopeeContaIlegivel,
          canal: 'shopee',
          caminho: v.caminho,
          campo: 'contaProdutoShopeeOuterRef',
          contaId: null,
          valor: valorDoVinculo(v.dados),
        });
        break;
      case 'inexistente':
        contaInexistente += 1;
        achados.add({
          classe: CLASSE.shopeeContaInexistente,
          canal: 'shopee',
          caminho: v.caminho,
          campo: 'contaProdutoShopeeOuterRef',
          contaId: conta.contaId,
          valor: valorDoVinculo(v.dados),
        });
        break;
      case 'outro-tipo':
        achados.add({
          classe: CLASSE.shopeeContaDeOutroTipo,
          canal: 'shopee',
          caminho: v.caminho,
          campo: 'contaProdutoShopeeOuterRef',
          contaId: conta.contaId,
          valor: { ...valorDoVinculo(v.dados), tipoDaConta: conta.tipoDaConta ?? null },
        });
        break;
      case 'valida': {
        anunciosVivos += 1;
        anunciosPorConta.set(conta.contaId, (anunciosPorConta.get(conta.contaId) ?? 0) + 1);
        let doProduto = contasDoProduto.get(produtoId);
        if (!doProduto) contasDoProduto.set(produtoId, (doProduto = new Set()));
        doProduto.add(conta.contaId);
        break;
      }
    }
  }

  /* -- 2. Every existing produto holding a Shopee link ---------------------- */
  const plano: Adicao[] = [];
  const raizesComAnuncioVivo: string[] = [];
  let ausente = 0;
  let campoInvalido = 0;
  const produtosComVinculo = [...entrada.produtos.entries()]
    .filter(([, p]) => p.existe)
    .map(([id]) => id)
    .sort(comparar);

  for (const produtoId of produtosComVinculo) {
    const produto = entrada.produtos.get(produtoId)!;
    const caminho = `${PRODUTOS}/${produtoId}`;
    const armazenado = produto.integracoesComProduto;
    const valorArmazenado = armazenado ?? null;
    const raiz = raizDe(produto.paiId, produtoId);
    const contasVivas = [...(contasDoProduto.get(produtoId) ?? [])].sort(comparar);
    if (raiz === null && contasVivas.length > 0) raizesComAnuncioVivo.push(produtoId);

    // 2a. The gated half: each Shopee conta this produto's own live links count for.
    for (const contaId of contasVivas) {
      if (!campoAceitaUniao(armazenado)) {
        campoInvalido += 1;
        achados.add({
          classe: CLASSE.shopeeCampoInvalido,
          canal: 'shopee',
          caminho,
          campo: 'integracoesComProduto',
          contaId,
          valor: valorArmazenado,
        });
      } else if (!arrayContem(armazenado, contaId)) {
        ausente += 1;
        plano.push({ produtoId, contaId });
        achados.add({
          classe: CLASSE.shopeeAusente,
          canal: 'shopee',
          caminho,
          campo: 'integracoesComProduto',
          contaId,
          valor: valorArmazenado,
        });
      }

      // The sweeps' `paiId == null` pre-filter never selects a produto with a parent.
      if (raiz !== null) {
        achados.add({
          classe: CLASSE.shopeeVinculoEmFilho,
          canal: 'shopee',
          caminho,
          campo: 'paiId',
          contaId,
          valor: { raiz },
        });
      }
    }

    // 2b. Path-shaped entries: inert for every sweep, reported, never touched.
    if (Array.isArray(armazenado)) {
      for (const elemento of armazenado) {
        const contaDaEntrada = contaIdFromRef(elemento);
        if (contaDaEntrada === null) continue;
        achados.add({
          classe: CLASSE.entradaEmFormaDeCaminho,
          canal: 'ancora',
          caminho,
          campo: 'integracoesComProduto',
          contaId: contaDaEntrada,
          valor: elemento,
        });
      }
    }

    // 2c. The children of a root with a live listing (read 4), report only.
    if (raiz === null && entrada.filhos !== null) {
      for (const filho of entrada.filhos.get(produtoId) ?? []) {
        if (filho.id === produtoId) continue;
        for (const contaId of contasVivas) {
          // A child holding its own live link of the conta is judged above, by its own row.
          if (contasDoProduto.get(filho.id)?.has(contaId)) continue;
          if (arrayContem(filho.integracoesComProduto, contaId)) continue;
          achados.add({
            classe: CLASSE.shopeeFilhoSemConta,
            canal: 'shopee',
            caminho: `${PRODUTOS}/${filho.id}`,
            campo: 'integracoesComProduto',
            contaId,
            valor: { raiz: produtoId, integracoesComProduto: filho.integracoesComProduto ?? null },
          });
        }
      }
    }
  }

  const recusa = motivoDeRecusa(contasDoCanal.length, anunciosVivos);
  return {
    achados: achados.ordenados(),
    plano: plano.sort(
      (a, b) => comparar(a.produtoId, b.produtoId) || comparar(a.contaId, b.contaId),
    ),
    gate: {
      ausente,
      campoInvalido,
      contasShopee: contasDoCanal.length,
      anunciosVivos,
      produtos: produtosComVinculo.length,
      contaInexistente,
      recusa,
    },
    anunciosVivosPorConta: [...anunciosPorConta.entries()].sort((a, b) => comparar(a[0], b[0])),
    raizesComAnuncioVivo,
  };
}

/* -------------------------------------------------------------------------- */
/*                                  Summary                                    */
/* -------------------------------------------------------------------------- */

/**
 * The gate line of a refusal: `NAO-AVALIADO`, never `0 0`. `anunciosVivos` is `null` when the
 * refusal came before the walk.
 */
export function linhaDeRecusa(
  motivo: MotivoDeRecusa,
  contasShopeeN: number,
  anunciosVivos: number | null,
): string {
  const vivos = anunciosVivos === null ? '' : ` anuncios-vivos=${anunciosVivos}`;
  return `GATE shopee: NAO-AVALIADO ${motivo} contas-shopee=${contasShopeeN}${vivos}`;
}

/** The one gate line the runbook reads. A refusal never prints `0 0`. */
export function linhaDoGate(gate: Gate): string {
  if (gate.recusa !== null) {
    return linhaDeRecusa(gate.recusa, gate.contasShopee, gate.anunciosVivos);
  }
  return (
    `GATE shopee: ausente=${gate.ausente} campo-invalido=${gate.campoInvalido} ` +
    `contas-shopee=${gate.contasShopee} anuncios-vivos=${gate.anunciosVivos} ` +
    `produtos=${gate.produtos} => ${gatePassa(gate) ? 'PASSA' : 'BLOQUEIA'}`
  );
}

/** Counts per (channel, conta, class), sorted: the summary table's rows. */
export function contagemPorConta(
  achados: readonly Achado[],
): Array<{ canal: Canal; contaId: string | null; classe: Classe; n: number }> {
  const porChave = new Map<
    string,
    { canal: Canal; contaId: string | null; classe: Classe; n: number }
  >();
  for (const a of achados) {
    const chave = `${a.canal}\u0000${a.contaId ?? ''}\u0000${a.classe}`;
    const linha = porChave.get(chave);
    if (linha) linha.n += 1;
    else porChave.set(chave, { canal: a.canal, contaId: a.contaId, classe: a.classe, n: 1 });
  }
  return [...porChave.values()].sort(
    (a, b) =>
      comparar(a.canal, b.canal) ||
      comparar(a.contaId ?? '', b.contaId ?? '') ||
      comparar(a.classe, b.classe),
  );
}
