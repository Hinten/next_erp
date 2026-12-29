import { samePrecos, type PrecosMap } from '@delfrance/schemas';

/** Everything the audit reads of a produto. A closed list: an unlisted field reads `undefined`. */
export const CAMPOS_LIDOS = ['paiId', 'sku', 'precos', 'propagatePriceToChildren'] as const;

/** A stored produto, reduced to what the rule reads. Imported rows may hold anything. */
export interface ProdutoLido {
  id: string;
  sku: string | null;
  paiId: string | null;
  /** `onProdutoChanged`'s own test: a missing field propagates. */
  propaga: boolean;
  precos: PrecosMap;
}

/**
 * `samePrecos` reads `.valor` of every entry, so an entry that is not an object
 * would throw and lose the whole run. It becomes an entry with no value.
 */
function lerPrecos(v: unknown): PrecosMap {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  return Object.fromEntries(
    Object.entries(v).map(([lista, preco]) => [
      lista,
      typeof preco === 'object' && preco !== null ? preco : { valor: null },
    ]),
  ) as PrecosMap;
}

export function lerProduto(id: string, data: Record<string, unknown>): ProdutoLido {
  return {
    id,
    sku: typeof data.sku === 'string' && data.sku !== '' ? data.sku : null,
    // `''` stays: the trigger tests `paiId == null`, so such a row is a variation of nothing.
    paiId: data.paiId == null ? null : String(data.paiId),
    propaga: data.propagatePriceToChildren !== false,
    precos: lerPrecos(data.precos),
  };
}

export interface ListaDivergente {
  lista: string;
  /** `null` when that side has no price in this table. */
  pai: number | null;
  variacao: number | null;
}

export interface VariacaoDivergente {
  id: string;
  sku: string | null;
  listas: ListaDivergente[];
}

export interface FamiliaDivergente {
  pai: ProdutoLido;
  totalDeVariacoes: number;
  /** Ids of the price tables that differ in at least one variation. */
  listas: string[];
  variacoes: VariacaoDivergente[];
}

export interface Resultado {
  divergentes: FamiliaDivergente[];
  /** Variations whose `paiId` names no stored produto. */
  orfas: ProdutoLido[];
  /** Variations of a parent with «Propagar preço» off: a different price is allowed. */
  propagacaoDesligada: number;
  /** Variations whose parent is itself a variation: the trigger never copies to them. */
  paiEhVariacao: number;
}

const soALista = (precos: PrecosMap, lista: string): PrecosMap => {
  const preco = precos?.[lista];
  return preco === undefined ? {} : { [lista]: preco };
};

/** The tables that differ, each one decided by `samePrecos` on that table alone. */
function listasDivergentes(variacao: PrecosMap, pai: PrecosMap): ListaDivergente[] {
  if (samePrecos(variacao, pai)) return [];
  return [...new Set([...Object.keys(pai ?? {}), ...Object.keys(variacao ?? {})])]
    .filter((lista) => !samePrecos(soALista(variacao, lista), soALista(pai, lista)))
    .map((lista) => ({
      lista,
      pai: pai?.[lista]?.valor ?? null,
      variacao: variacao?.[lista]?.valor ?? null,
    }));
}

/** Takes the whole collection: a parent can come after its variations in key order. */
export function compararFamilias(produtos: readonly ProdutoLido[]): Resultado {
  const porId = new Map(produtos.map((p) => [p.id, p]));
  const filhosPorPai = new Map<ProdutoLido, ProdutoLido[]>();
  const resultado: Resultado = {
    divergentes: [],
    orfas: [],
    propagacaoDesligada: 0,
    paiEhVariacao: 0,
  };
  for (const produto of produtos) {
    if (produto.paiId === null) continue;
    const pai = porId.get(produto.paiId);
    if (!pai) resultado.orfas.push(produto);
    else if (pai.paiId !== null) resultado.paiEhVariacao += 1;
    else if (!pai.propaga) resultado.propagacaoDesligada += 1;
    else {
      const irmaos = filhosPorPai.get(pai);
      if (irmaos) irmaos.push(produto);
      else filhosPorPai.set(pai, [produto]);
    }
  }
  for (const [pai, filhos] of filhosPorPai) {
    const variacoes = filhos
      .map((f) => ({ id: f.id, sku: f.sku, listas: listasDivergentes(f.precos, pai.precos) }))
      .filter((v) => v.listas.length > 0);
    if (variacoes.length === 0) continue;
    resultado.divergentes.push({
      pai,
      totalDeVariacoes: filhos.length,
      listas: [...new Set(variacoes.flatMap((v) => v.listas.map((l) => l.lista)))].sort(),
      variacoes,
    });
  }
  return resultado;
}

/** The counts the operator reads first, and how to repair what they show. */
export function linhasDoRelatorio(r: Resultado, docsScanned: number): string[] {
  const porLista = new Map<string, number>();
  for (const { lista } of r.divergentes.flatMap((f) => f.variacoes.flatMap((v) => v.listas))) {
    porLista.set(lista, (porLista.get(lista) ?? 0) + 1);
  }
  const variacoes = r.divergentes.reduce((n, f) => n + f.variacoes.length, 0);
  return [
    `produtos lidos: ${docsScanned}`,
    `produtos com variações de preço diferente do pai: ${r.divergentes.length} (${variacoes} variações)`,
    ...[...porLista].sort().map(([lista, n]) => `  lista ${lista}: ${n} variações`),
    `variações cujo pai não existe: ${r.orfas.length}`,
    `não comparadas, propagação desligada no pai: ${r.propagacaoDesligada}`,
    `não comparadas, o pai também é uma variação: ${r.paiEhVariacao}`,
    ...(r.divergentes.length > 0
      ? [
          'Para corrigir um produto: desligue «Propagar preço para as variações», salve, ligue de novo e salve.',
          '⚠️ Isso copia TODAS as listas de preços do pai para as variações. Confira os preços no arquivo antes.',
        ]
      : []),
  ];
}
