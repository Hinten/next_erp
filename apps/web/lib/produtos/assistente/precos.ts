import { valuesEqual } from '@delfrance/core/equality';
import { roundReais } from '@delfrance/core/money';
import {
  calcularPreco,
  idFromRefOrNull,
  temComposicaoDeKit,
  type DimensoesEfetivas,
  type ListaDePrecos,
  type Produto,
} from '@delfrance/schemas';
import {
  carregarDimensoesDoRascunho,
  descreverRecusaDimensoes,
  memoizarLeituraDeProdutos,
  rascunhoParaDimensoes,
} from '../dimensoesDoRascunho';
import { carregarCustoDoKit } from '../kitCusto';
import { stripKitForSave } from '../kitDraft';

interface FormPrecosAssistente {
  /** The produto doc id (a transient form field in edit mode) — keys the draft so a self-reference reads as a cycle. */
  id?: unknown;
  custo?: number | null;
  pesoLiquidoKg?: number | null;
  categoriaProdutoOuterRef?: unknown;
  ehKit?: boolean | null;
  componentesKit?: unknown;
  paiId?: string | null;
  precos?: Readonly<Record<string, { valor?: number | null; _delete?: boolean }>> | null;
}

/**
 * Does the form's produto take its weight from its components (#2358)? A kit
 * with components, or a kit-variation child carrying its own recipe. Its
 * stored `pesoLiquidoKg` is then a copy nothing maintains and is never used.
 */
function pesoDosComponentes(form: FormPrecosAssistente): boolean {
  return temComposicaoDeKit(
    rascunhoParaDimensoes({
      ehKit: form.ehKit,
      componentesKit: form.componentesKit,
      paiId: form.paiId,
    }).produto,
  );
}

/** Capture only the live inputs feeding the calculation and price-row guards. */
export function lerBasePrecosAssistente(form: FormPrecosAssistente) {
  const pesoDoKit = pesoDosComponentes(form);
  return {
    custo: form.ehKit ? null : (form.custo ?? null),
    // `null` for a kit: its weight is computed from the components, and the
    // form's stored copy must not even take part in the "did it change" guard.
    pesoKg: pesoDoKit ? null : (form.pesoLiquidoKg ?? 0.25),
    idCategoria: idFromRefOrNull(form.categoriaProdutoOuterRef),
    ehKit: form.ehKit === true,
    pesoDoKit,
    quantidades: Object.fromEntries(
      Object.entries(
        form.ehKit || pesoDoKit ? (stripKitForSave(form.componentesKit) ?? {}) : {},
      ).map(([id, componente]) => [id, componente.quantidade]),
    ),
    precos: Object.fromEntries(
      Object.entries(form.precos ?? {}).map(([id, entrada]) => [
        id,
        { valor: entrada?.valor ?? null, removido: entrada?._delete === true },
      ]),
    ),
  };
}

type BasePrecosAssistente = ReturnType<typeof lerBasePrecosAssistente>;

export function basePrecosAssistenteIgual(a: BasePrecosAssistente, b: BasePrecosAssistente) {
  return valuesEqual(a, b);
}

type Lista = { id: string; data: ListaDePrecos };
/**
 * What `carregarProdutos` returns per id — the caller reads whole produto docs;
 * the kit weight additionally reads the composition and the five measurements,
 * tolerantly (a missing one reads `null`).
 */
type Componente = Pick<Produto, 'custo' | 'paiId' | 'nome' | 'sku'> &
  Partial<
    Pick<
      Produto,
      | 'ehKit'
      | 'componentesKit'
      | 'pesoBrutoKg'
      | 'pesoLiquidoKg'
      | 'alturaCm'
      | 'larguraCm'
      | 'profundidadeCm'
    >
  >;

interface SugestaoPrecosInput {
  /** Only price lists eligible for an ERP price draft. */
  listas: () => readonly Lista[];
  listaIds?: readonly string[];
  lerForm: () => FormPrecosAssistente;
  carregarProdutos: (ids: string[]) => Promise<ReadonlyMap<string, Componente>>;
}

interface SugestaoPrecos {
  alteracoes: Array<{ listaId: string; valor: number }>;
  avisos: string[];
}

/** Resolve the ERP formula and propose a draft price strictly above the effective cost. */
export async function sugerirPrecosAssistente({
  listas,
  listaIds,
  lerForm,
  carregarProdutos,
}: SugestaoPrecosInput): Promise<SugestaoPrecos> {
  const form = lerForm();
  const base = lerBasePrecosAssistente(form);
  const idsSolicitados = listaIds ? new Set(listaIds) : null;
  function lerListasAtivas() {
    return listas().filter(
      (lista) => lista.data.ativo && (!idsSolicitados || idsSolicitados.has(lista.id)),
    );
  }
  const listasAtivas = structuredClone(lerListasAtivas());
  if (listasAtivas.length === 0) {
    return {
      alteracoes: [],
      avisos: ['Nenhuma lista de preços ativa e disponível para recalcular.'],
    };
  }

  const resultado: SugestaoPrecos = { alteracoes: [], avisos: [] };
  const idsDisponiveis = new Set(listasAtivas.map(({ id }) => id));
  if (idsSolicitados && [...idsSolicitados].some((id) => !idsDisponiveis.has(id))) {
    resultado.avisos.push('Algumas listas solicitadas estão inativas ou indisponíveis.');
  }

  let custo = base.custo;
  // One read per produto for the kit cost AND the kit weight.
  const ler = memoizarLeituraDeProdutos(carregarProdutos);
  let resolvido: Awaited<ReturnType<typeof carregarCustoDoKit<Componente>>> | null = null;
  if (base.ehKit) {
    const componentes = stripKitForSave(form.componentesKit);
    if (
      !componentes ||
      Object.values(base.quantidades).some((qtd) => !Number.isSafeInteger(qtd) || qtd < 1)
    ) {
      resultado.avisos.push(
        'Informe os componentes do kit e suas quantidades antes de recalcular.',
      );
      return resultado;
    }
    resolvido = await carregarCustoDoKit(componentes, ler);
  }
  // The kit's líquido weight, computed from the components on screen — the
  // series this screen always used, now from the same reader the sends use.
  let dimensoes: DimensoesEfetivas | null = null;
  if (base.pesoDoKit) {
    dimensoes = await carregarDimensoesDoRascunho(rascunhoParaDimensoes(form), ler);
  }
  if (
    (base.ehKit || base.pesoDoKit) &&
    (!basePrecosAssistenteIgual(base, lerBasePrecosAssistente(lerForm())) ||
      !valuesEqual(listasAtivas, lerListasAtivas()))
  ) {
    resultado.avisos.push('Os dados do cálculo mudaram. Recalcule os preços novamente.');
    return resultado;
  }
  if (resolvido) {
    const { faltando, produtos } = resolvido;
    if (faltando.length > 0) {
      const nomes = faltando.map((id) => {
        const produto = produtos.get(id);
        return produto?.sku || produto?.nome || id;
      });
      resultado.avisos.push(`Componentes sem custo cadastrado: ${nomes.join(', ')}.`);
      return resultado;
    }
    custo = resolvido.custo;
  }
  if (dimensoes?.origem === 'recusado') {
    resultado.avisos.push(
      `Não foi possível calcular o peso do kit: ${descreverRecusaDimensoes(dimensoes)}`,
    );
    return resultado;
  }
  const pesoKg =
    dimensoes === null ? (base.pesoKg ?? 0.25) : (dimensoes.dimensoes.pesoLiquidoKg ?? 0.25);

  if (custo === null || !Number.isFinite(custo) || custo <= 0) {
    resultado.avisos.push('Informe um custo válido e maior que zero para recalcular.');
    return resultado;
  }
  if (!Number.isFinite(pesoKg) || pesoKg < 0) {
    resultado.avisos.push('Informe um peso líquido válido para recalcular.');
    return resultado;
  }

  for (const { id, data } of listasAtivas) {
    const atual = base.precos[id];
    if (atual?.removido) {
      resultado.avisos.push(`“${data.nome}” tem remoção pendente.`);
      continue;
    }
    const preco = calcularPreco(data, custo, {
      idCategoria: base.idCategoria,
      pesoKg,
    });
    if (!preco || !Number.isFinite(preco.valor) || preco.valor <= 0) {
      resultado.avisos.push(`Nenhuma fórmula aplicável gerou um preço válido para “${data.nome}”.`);
      continue;
    }
    if (preco.valor <= custo) {
      resultado.avisos.push(`O preço calculado de “${data.nome}” é igual ou inferior ao custo.`);
      continue;
    }
    if (atual?.valor != null && roundReais(atual.valor) === preco.valor) continue;
    resultado.alteracoes.push({ listaId: id, valor: preco.valor });
  }
  return resultado;
}
