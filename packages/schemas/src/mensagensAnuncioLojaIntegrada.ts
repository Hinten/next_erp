import { z } from 'zod';
import { ACAO_ANUNCIO_LI, type AcaoAnuncioLi } from './anuncioLojaIntegrada';
import { CAMPO_PRODUTO_LI, type CampoProdutoLi } from './comparacaoProdutoLojaIntegrada';
import { PROFUNDIDADE_MAX_KIT, type MotivoRecusaDimensoes } from './produto/pureLogic/dimensoesKit';

/**
 * Every sentence a Loja Integrada listing says to a person (master plan step 11), in pt-BR: what is
 * wrong and what to do next. The answers of a click ({@link MENSAGEM_INICIO_ANUNCIO_LI}), and three
 * lists, each with one total map the compiler checks:
 *
 *  - refusals: what the ERP sees by itself, with no call to the store;
 *  - job codes: how a job ended, or what is wrong with one of its products;
 *  - notes: they never stop a send.
 *
 * `rotulo` is how a produto is named: its SKU, else its name, else its id. A list shows ten items.
 */

/** A code without params takes `{}` and nothing else. */
type SemParams = Readonly<Record<string, never>>;
type FluxoDoAnuncioLi = 'preco' | 'estoque';
type MedidaDoAnuncioLi = 'peso' | 'altura' | 'largura' | 'profundidade';
/** Why a kit's weight and box cannot be computed at all (#2358) — `semCaixa` has its own code. */
export type MotivoKitNaoCalculavelLi = Exclude<MotivoRecusaDimensoes, 'semCaixa'>;

/** What a person calls each product field. */
export const ROTULO_CAMPO_PRODUTO_LI: Readonly<Record<CampoProdutoLi, string>> = {
  nome: 'Nome',
  descricao: 'Descrição',
  peso: 'Peso',
  altura: 'Altura',
  largura: 'Largura',
  profundidade: 'Profundidade',
  categorias: 'Categoria',
  marca: 'Marca',
  destaque: 'Destaque',
  usado: 'Produto usado',
  sku: 'SKU',
  ativo: 'Visível na loja',
  pai: 'Produto principal',
  grades: 'Grupos de variações',
  opcoes: 'Opções da variação',
  gtin: 'GTIN',
  mpn: 'MPN',
  ncm: 'NCM',
  video: 'Vídeo',
  url: 'Endereço na loja',
  imagens: 'Fotos',
};

const ROTULO_ACAO: Readonly<Record<AcaoAnuncioLi, string>> = {
  enviar: 'Enviar',
  pausar: 'Pausar',
  reativar: 'Reativar',
};

const ROTULO_MEDIDA: Readonly<Record<MedidaDoAnuncioLi, string>> = {
  peso: 'o peso bruto',
  altura: 'a altura',
  largura: 'a largura',
  profundidade: 'a profundidade',
};

const ENVIO_DO_FLUXO: Readonly<Record<FluxoDoAnuncioLi, string>> = {
  preco: 'o envio de preços',
  estoque: 'o envio de estoque',
};

const CONTA_LI = 'Canais de venda › Loja Integrada';

/** Why a flow sends nothing: a note's motive, and a hidden variation's (no final period). */
const MOTIVO_FLUXO: Readonly<Record<MotivoFluxoNaoEnviadoLi, (fluxo: FluxoDoAnuncioLi) => string>> =
  {
    desligado: (fluxo) => `${ENVIO_DO_FLUXO[fluxo]} está desligado ou em teste`,
    'sem-tabela': () => `a conta não tem tabela de preços. Escolha uma em ${CONTA_LI}`,
    'sem-deposito': () => `a conta não tem depósito. Escolha um em ${CONTA_LI}`,
  };
const VINCULOS = 'Inventário › Variações';

const MAX_ITENS = 10;

/** "a, b e c", or the first ten and "e mais 3". */
function lista(itens: readonly (string | number)[]): string {
  const resto = itens.length - MAX_ITENS;
  if (resto > 0) return `${itens.slice(0, MAX_ITENS).join(', ')} e mais ${String(resto)}`;
  const inicio = itens.slice(0, -1).join(', ');
  const fim = String(itens.at(-1) ?? '');
  return inicio === '' ? fim : `${inicio} e ${fim}`;
}

const listaDeCampos = (campos: readonly CampoProdutoLi[]) =>
  lista(campos.map((c) => ROTULO_CAMPO_PRODUTO_LI[c]));

/** The yes-or-no fields: their comparison texts `true` and `false` read `sim` and `não`. */
const CAMPOS_SIM_OU_NAO: ReadonlySet<CampoProdutoLi> = new Set([
  CAMPO_PRODUTO_LI.destaque,
  CAMPO_PRODUTO_LI.usado,
]);
const SIM_OU_NAO: ReadonlyMap<string, string> = new Map([
  ['true', 'sim'],
  ['false', 'não'],
]);

/** A field's value as a person reads it; `null`: the store had none. */
function valorDoCampo(campo: CampoProdutoLi, valor: string | null): string {
  if (valor === null) return 'vazio';
  return (CAMPOS_SIM_OU_NAO.has(campo) ? SIM_OU_NAO.get(valor) : undefined) ?? valor;
}

/** `1 foto` or `3 fotos`. */
const contar = (n: number, um: string, varios: string) => `${String(n)} ${n === 1 ? um : varios}`;

/* -------------------------------------------------------------------------- */
/*                                   Refusals                                  */
/* -------------------------------------------------------------------------- */

/** Why a click is refused. The order of this list is the order a person reads them in. */
export const codigoRecusaAnuncioLiSchema = z.enum([
  'conta-inativa',
  'credencial',
  'produto-ausente',
  'nao-e-raiz',
  'sem-variacoes',
  'variacoes-demais',
  'nome-vazio',
  'sku-vazio',
  'sku-invalido',
  'sku-repetido',
  'medida-faltando',
  'kit-sem-caixa',
  'kit-nao-calculavel',
  'sem-opcoes',
  'variante-inexistente',
  'variante-sem-opcao',
  'vinculos-em-conflito',
  'opcoes-repetidas',
  'grupos-diferentes',
  'sem-tabela-preco',
  'sem-preco',
  'sem-deposito',
  'tabela-medidas-ausente',
  'estoque-ambiguo',
  'dois-vinculos',
  'vinculo-ilegivel',
  'familia-quebrada',
  'id-de-outro-produto',
  'sem-categoria',
  'sem-marca',
  'descricao-grande',
  'fluxo-fechado',
  'nao-vinculado',
  'envio-nao-terminou',
]);
export type CodigoRecusaAnuncioLi = z.infer<typeof codigoRecusaAnuncioLiSchema>;

/** Named members of {@link codigoRecusaAnuncioLiSchema} — see `delfrance/prefer-schema-enum`. */
export const CODIGO_RECUSA_ANUNCIO_LI = {
  contaInativa: 'conta-inativa',
  credencial: 'credencial',
  produtoAusente: 'produto-ausente',
  naoERaiz: 'nao-e-raiz',
  semVariacoes: 'sem-variacoes',
  variacoesDemais: 'variacoes-demais',
  nomeVazio: 'nome-vazio',
  skuVazio: 'sku-vazio',
  skuInvalido: 'sku-invalido',
  skuRepetido: 'sku-repetido',
  medidaFaltando: 'medida-faltando',
  kitSemCaixa: 'kit-sem-caixa',
  kitNaoCalculavel: 'kit-nao-calculavel',
  semOpcoes: 'sem-opcoes',
  varianteInexistente: 'variante-inexistente',
  varianteSemOpcao: 'variante-sem-opcao',
  vinculosEmConflito: 'vinculos-em-conflito',
  opcoesRepetidas: 'opcoes-repetidas',
  gruposDiferentes: 'grupos-diferentes',
  semTabelaPreco: 'sem-tabela-preco',
  semPreco: 'sem-preco',
  semDeposito: 'sem-deposito',
  tabelaMedidasAusente: 'tabela-medidas-ausente',
  estoqueAmbiguo: 'estoque-ambiguo',
  doisVinculos: 'dois-vinculos',
  vinculoIlegivel: 'vinculo-ilegivel',
  familiaQuebrada: 'familia-quebrada',
  idDeOutroProduto: 'id-de-outro-produto',
  semCategoria: 'sem-categoria',
  semMarca: 'sem-marca',
  descricaoGrande: 'descricao-grande',
  fluxoFechado: 'fluxo-fechado',
  naoVinculado: 'nao-vinculado',
  envioNaoTerminou: 'envio-nao-terminou',
} as const satisfies Record<string, CodigoRecusaAnuncioLi>;

/** `raiz`: the produto is the main product, and its way out is another one. */
export interface ParamsRecusaAnuncioLi {
  'conta-inativa': SemParams;
  credencial: { readonly conta: string };
  'produto-ausente': SemParams;
  'nao-e-raiz': SemParams;
  'sem-variacoes': SemParams;
  'variacoes-demais': { readonly n: number };
  'nome-vazio': { readonly rotulo: string };
  'sku-vazio': { readonly rotulo: string };
  'sku-invalido': { readonly sku: string };
  'sku-repetido': { readonly sku: string };
  'medida-faltando': { readonly rotulo: string; readonly campos: readonly MedidaDoAnuncioLi[] };
  /**
   * A kit's box comes from its components (#2358) and none has all three sizes. `rotulo`: ONE
   * component to measure (one line per component, so the line is the same for every kit that uses
   * it). The kit's own sizes are never asked for: nothing reads them.
   */
  'kit-sem-caixa': { readonly rotulo: string };
  /**
   * A kit whose weight and box cannot be computed at all (#2358). `rotulo`: one produto to fix;
   * `cadeia`: the kits of the cycle or of the chain too deep, in order (empty for `naoCarregado`).
   */
  'kit-nao-calculavel': {
    readonly rotulo: string;
    readonly motivo: MotivoKitNaoCalculavelLi;
    readonly cadeia: readonly string[];
  };
  'sem-opcoes': { readonly rotulo: string };
  'variante-inexistente': { readonly rotulo: string };
  'variante-sem-opcao': {
    readonly grupo: string;
    readonly variante: string;
    readonly conta: string;
  };
  /** One grupo, or the ones that share a grade or an option of the store. */
  'vinculos-em-conflito': { readonly grupos: readonly string[]; readonly conta: string };
  'opcoes-repetidas': { readonly rotulo1: string; readonly rotulo2: string };
  'grupos-diferentes': { readonly rotulo: string };
  'sem-tabela-preco': { readonly conta: string };
  /** `promocional`: the bad price is in the promotional table, where none is needed. */
  'sem-preco': {
    readonly rotulo: string;
    readonly tabela: string;
    readonly promocional: boolean;
  };
  'sem-deposito': { readonly conta: string };
  'tabela-medidas-ausente': SemParams;
  'estoque-ambiguo': { readonly rotulo: string };
  'dois-vinculos': {
    readonly rotulo: string;
    readonly conta: string;
    readonly ids: readonly number[];
    readonly raiz: boolean;
  };
  'vinculo-ilegivel': { readonly rotulo: string; readonly conta: string; readonly raiz: boolean };
  /**
   * `raiz`: the main product is linked to a variation of the store. `variacao`: this one is under
   * another main product. `todas`: no linked variation matches the main product.
   */
  'familia-quebrada':
    | { readonly caso: 'raiz' | 'variacao'; readonly rotulo: string }
    | { readonly caso: 'todas' };
  'id-de-outro-produto': { readonly rotulo: string; readonly id: number; readonly nome: string };
  'sem-categoria': SemParams;
  'sem-marca': SemParams;
  'descricao-grande': SemParams;
  /** The closed ones. `novas`: the variations to create, none when the whole product is new. */
  'fluxo-fechado': {
    readonly fluxos: readonly FluxoDoAnuncioLi[];
    readonly novas: readonly string[];
  };
  'nao-vinculado': { readonly conta: string };
  'envio-nao-terminou': SemParams;
}

/** A variation can be unlinked alone. Without the main product's link, every variation breaks. */
const desvincule = (raiz: boolean) =>
  `Desvincule ${raiz ? 'o produto inteiro' : 'esta variação'} e importe de novo com "Só vincular".`;

/** The kits of a cycle or of a chain too deep, as a person follows them. */
const cadeiaDeKits = (cadeia: readonly string[]) => cadeia.join(' › ');

/** A kit's measures cannot be computed: what to fix, never "fill in the kit's measures". */
function textoKitNaoCalculavel(p: ParamsRecusaAnuncioLi['kit-nao-calculavel']): string {
  switch (p.motivo) {
    case 'ciclo':
      return (
        `${p.rotulo} está num ciclo de kits (${cadeiaDeKits(p.cadeia)}): ` +
        'um kit não pode conter a si mesmo, e o peso e a caixa não podem ser calculados. ' +
        'Tire o componente que fecha o ciclo, na aba Kit.'
      );
    case 'profundidade':
      return (
        `${p.rotulo} está numa cadeia de kits dentro de kits com mais de ` +
        `${String(PROFUNDIDADE_MAX_KIT + 1)} níveis (${cadeiaDeKits(p.cadeia)}), ` +
        'e o peso e a caixa não podem ser calculados. ' +
        'Use componentes que não sejam kits, na aba Kit.'
      );
    case 'naoCarregado':
      return (
        `${p.rotulo} não pôde ser lido para calcular o peso e a caixa do kit. ` +
        'Envie de novo; se continuar, confira os componentes do kit na aba Kit.'
      );
  }
}

const textoCredencial = (p: { readonly conta: string }) =>
  `A conta ${p.conta} está sem credencial válida. ` +
  `Abra a conta em ${CONTA_LI} e confira a credencial.`;

const TEXTOS_RECUSA: {
  readonly [C in CodigoRecusaAnuncioLi]: (p: ParamsRecusaAnuncioLi[C]) => string;
} = {
  'conta-inativa': () =>
    `A conta da Loja Integrada não existe ou está inativa. Confira em ${CONTA_LI}.`,
  credencial: textoCredencial,
  'produto-ausente': () => 'Produto não encontrado. Ele pode ter sido excluído: atualize a página.',
  'nao-e-raiz': () => 'Esta é uma variação. Abra o produto principal e faça isso por lá.',
  'sem-variacoes': () =>
    'Só é possível enviar à Loja Integrada produtos com variações. ' +
    'Na aba Variações do produto, escolha um grupo e uma opção (por exemplo, Tamanho › Único) ' +
    'e clique em "Gerar variações".',
  'variacoes-demais': (p) =>
    `Este produto tem ${String(p.n)} variações. A Loja Integrada aceita no máximo 50. ` +
    'Separe as variações em mais de um produto.',
  'nome-vazio': (p) => `${p.rotulo}: preencha o nome.`,
  'sku-vazio': (p) => `${p.rotulo}: preencha o SKU.`,
  'sku-invalido': (p) =>
    `O SKU "${p.sku}" não é aceito: use até 255 caracteres, sem espaço no início ou no fim.`,
  'sku-repetido': (p) =>
    `O SKU ${p.sku} está repetido neste produto. ` +
    'Cada variação e o produto principal precisam de um SKU próprio.',
  'medida-faltando': (p) =>
    `${p.rotulo}: preencha ${lista(p.campos.map((c) => ROTULO_MEDIDA[c]))} ` +
    'na aba Dimensões e peso.',
  'kit-sem-caixa': (p) =>
    `${p.rotulo}: preencha a altura, a largura e a profundidade na aba Dimensões e peso. ` +
    'É componente de um kit, e a caixa do kit é calculada pelos componentes: ' +
    'nenhum deles tem as três medidas.',
  'kit-nao-calculavel': textoKitNaoCalculavel,
  'sem-opcoes': (p) =>
    `A variação ${p.rotulo} não tem opções escolhidas (cor, tamanho...). ` +
    'Abra essa variação e escolha as opções na aba Variações dela.',
  'variante-inexistente': (p) =>
    `A variação ${p.rotulo} usa uma opção que não existe mais no ERP. ` +
    'Abra essa variação e escolha as opções de novo na aba Variações dela.',
  'variante-sem-opcao': (p) =>
    `Vincule ${p.grupo} › ${p.variante} a uma opção da loja ${p.conta}, em ${VINCULOS}.`,
  'vinculos-em-conflito': (p) =>
    p.grupos.length === 1
      ? `O grupo ${lista(p.grupos)} tem vínculos em conflito com a loja ${p.conta}. ` +
        `Corrija em ${VINCULOS}.`
      : `Os grupos ${lista(p.grupos)} estão vinculados à mesma grade ou opção da loja ` +
        `${p.conta}. Deixe o vínculo em um só, em ${VINCULOS}.`,
  'opcoes-repetidas': (p) =>
    `${p.rotulo1} e ${p.rotulo2} ficariam com as mesmas opções na loja. ` +
    'Abra as duas e confira as opções na aba Variações de cada uma, ' +
    `e os vínculos em ${VINCULOS}.`,
  'grupos-diferentes': (p) =>
    'Todas as variações precisam usar os mesmos grupos na loja, com uma opção de cada. ' +
    `${p.rotulo} está diferente. Abra essa variação e confira as opções na aba Variações dela, ` +
    `e os vínculos em ${VINCULOS}.`,
  'sem-tabela-preco': (p) =>
    `A conta ${p.conta} não tem tabela de preços. Escolha uma em ${CONTA_LI}.`,
  'sem-preco': (p) =>
    p.promocional
      ? `O preço de ${p.rotulo} na tabela ${p.tabela} não é válido. ` +
        'Corrija ou remova esse preço na aba Preço e custo.'
      : `Falta um preço válido de ${p.rotulo} na tabela ${p.tabela}. Preencha na aba Preço e custo.`,
  'sem-deposito': (p) => `A conta ${p.conta} não tem depósito. Escolha um em ${CONTA_LI}.`,
  'tabela-medidas-ausente': () =>
    'A tabela de medidas deste produto não foi encontrada. ' +
    'Escolha a tabela de novo, ou deixe o campo vazio.',
  'estoque-ambiguo': (p) =>
    `${p.rotulo} tem dois registros de estoque no mesmo depósito, e o ERP não sabe qual vale. ` +
    'Lance a quantidade certa na aba Estoque desse produto, no depósito da conta, e envie de novo.',
  'dois-vinculos': (p) =>
    `${p.rotulo} tem mais de um vínculo com a loja ${p.conta} (produtos ${lista(p.ids)}). ` +
    desvincule(p.raiz),
  'vinculo-ilegivel': (p) =>
    `O vínculo de ${p.rotulo} com a loja ${p.conta} não é válido. ${desvincule(p.raiz)}`,
  'familia-quebrada': (p) => {
    const problema =
      p.caso === 'todas'
        ? 'Os vínculos das variações não combinam com o do produto principal.'
        : p.caso === 'raiz'
          ? `O produto principal ${p.rotulo} está vinculado a uma variação da loja.`
          : `O vínculo de ${p.rotulo} não combina com o do produto principal.`;
    return `${problema} ${desvincule(p.caso !== 'variacao')}`;
  },
  'id-de-outro-produto': (p) =>
    `${p.rotulo} e ${p.nome} estão vinculados ao mesmo produto da loja (${String(p.id)}). ` +
    'Desvincule o que estiver errado.',
  'sem-categoria': () => 'Escolha a categoria da Loja Integrada.',
  'sem-marca': () => 'Escolha a marca da Loja Integrada.',
  'descricao-grande': () =>
    'A descrição é grande demais. Reduza o texto, ou apague-o do ERP e edite no painel da loja.',
  'fluxo-fechado': (p) => {
    const oQue = p.novas.length === 0 ? 'produtos novos' : `variações novas (${lista(p.novas)})`;
    const estado =
      p.fluxos.length === 1
        ? 'está desligado, em teste ou mal configurado'
        : 'estão desligados, em teste ou mal configurados';
    return (
      `Ainda não é possível criar ${oQue} por aqui: ` +
      `${lista(p.fluxos.map((f) => ENVIO_DO_FLUXO[f]))} ${estado}. ` +
      'Crie no painel da loja e use a importação "Só vincular".'
    );
  },
  'nao-vinculado': (p) =>
    `Este produto não está vinculado à loja ${p.conta}. ` +
    'Envie o produto primeiro, ou importe com "Só vincular".',
  'envio-nao-terminou': () =>
    'O envio deste produto não terminou. Clique em Enviar com "Mostrar na loja" marcado.',
};

export function mensagemRecusaAnuncioLi<C extends CodigoRecusaAnuncioLi>(
  codigo: C,
  params: ParamsRecusaAnuncioLi[C],
): string {
  return TEXTOS_RECUSA[codigo](params);
}

/* -------------------------------------------------------------------------- */
/*                                  Job codes                                  */
/* -------------------------------------------------------------------------- */

/** How a job ended, or what is wrong with one of its products. */
export const codigoAnuncioLiSchema = z.enum([
  'categoria-inexistente',
  'marca-inexistente',
  'sku-ja-existe',
  'sku-na-lixeira',
  'opcao-ja-existe',
  'busca-inconclusiva',
  'criacao-incerta',
  'sku-diferente',
  'produto-nao-encontrado',
  'produto-removido',
  'produto-bloqueado',
  'familia-diferente',
  'grades-diferentes',
  'preco-nao-chegou',
  'estoque-nao-chegou',
  'filho-sem-preco',
  'filho-sem-estoque-gerenciado',
  'sem-fotos',
  'recusado-pela-loja',
  'dado-perdido',
  'loja-nao-respondeu',
  'falha-interna',
  'valvula',
  'fila',
  'credencial',
  'conferencia',
  'com-problemas',
  'sem-copia-segura',
]);
export type CodigoAnuncioLi = z.infer<typeof codigoAnuncioLiSchema>;

/** Named members of {@link codigoAnuncioLiSchema} — see `delfrance/prefer-schema-enum`. */
export const CODIGO_ANUNCIO_LI = {
  categoriaInexistente: 'categoria-inexistente',
  marcaInexistente: 'marca-inexistente',
  skuJaExiste: 'sku-ja-existe',
  skuNaLixeira: 'sku-na-lixeira',
  opcaoJaExiste: 'opcao-ja-existe',
  buscaInconclusiva: 'busca-inconclusiva',
  criacaoIncerta: 'criacao-incerta',
  skuDiferente: 'sku-diferente',
  produtoNaoEncontrado: 'produto-nao-encontrado',
  produtoRemovido: 'produto-removido',
  produtoBloqueado: 'produto-bloqueado',
  familiaDiferente: 'familia-diferente',
  gradesDiferentes: 'grades-diferentes',
  precoNaoChegou: 'preco-nao-chegou',
  estoqueNaoChegou: 'estoque-nao-chegou',
  filhoSemPreco: 'filho-sem-preco',
  filhoSemEstoqueGerenciado: 'filho-sem-estoque-gerenciado',
  semFotos: 'sem-fotos',
  recusadoPelaLoja: 'recusado-pela-loja',
  dadoPerdido: 'dado-perdido',
  lojaNaoRespondeu: 'loja-nao-respondeu',
  falhaInterna: 'falha-interna',
  valvula: 'valvula',
  fila: 'fila',
  credencial: 'credencial',
  conferencia: 'conferencia',
  comProblemas: 'com-problemas',
  semCopiaSegura: 'sem-copia-segura',
} as const satisfies Record<string, CodigoAnuncioLi>;

/** What a not-arrived sentence asks for when there is nothing to correct. */
type DepoisDoNaoChegouLi = 'esperar' | 'repetir';

/**
 * `preco-nao-chegou` and `estoque-nao-chegou`, built by `paramsNaoChegouLi`: `visivel` true when
 * the store's read showed the variation (absent: hidden); `depois` when there is nothing to
 * correct: wait for the send, or click Enviar again (absent: something to correct).
 */
interface ParamsNaoChegouLi {
  readonly rotulo: string;
  readonly motivo: string;
  readonly visivel?: boolean;
  readonly depois?: DepoisDoNaoChegouLi;
}

/** The last sentence of a not-arrived text, by `depois`. */
const FECHO_NAO_CHEGOU: Readonly<Record<DepoisDoNaoChegouLi, string>> = {
  esperar: 'Tente de novo quando o envio voltar.',
  repetir: 'Clique em Enviar de novo em alguns minutos.',
};

/**
 * `id` is the store's product id, and `pai` says it is the main product. `motivo` is a pt-BR clause
 * without its final full stop.
 */
export interface ParamsAnuncioLi {
  'categoria-inexistente': { readonly nome: string; readonly conta: string };
  'marca-inexistente': { readonly nome: string; readonly conta: string };
  'sku-ja-existe': { readonly sku: string; readonly id: number };
  'sku-na-lixeira': { readonly sku: string; readonly id: number };
  'opcao-ja-existe': { readonly rotulo: string; readonly id: number; readonly sku: string | null };
  'busca-inconclusiva': { readonly sku: string };
  'criacao-incerta': { readonly sku: string };
  'sku-diferente': { readonly id: number; readonly naLoja: string | null; readonly noErp: string };
  'produto-nao-encontrado': { readonly rotulo: string; readonly id: number; readonly pai: boolean };
  'produto-removido': { readonly rotulo: string; readonly id: number };
  'produto-bloqueado': { readonly rotulo: string; readonly id: number };
  'familia-diferente': { readonly rotulo: string; readonly pai: boolean };
  'grades-diferentes': SemParams;
  'preco-nao-chegou': ParamsNaoChegouLi;
  'estoque-nao-chegou': ParamsNaoChegouLi;
  'filho-sem-preco': { readonly rotulo: string };
  'filho-sem-estoque-gerenciado': { readonly rotulo: string };
  'sem-fotos': SemParams;
  /** `foto`: the refused write was the delete of a photo, of the old set or of the new one. */
  'recusado-pela-loja': {
    readonly rotulo: string;
    readonly status: number;
    readonly foto?: 'antiga' | 'nova';
  };
  'dado-perdido': { readonly rotulo: string; readonly campo: CampoProdutoLi };
  'loja-nao-respondeu': { readonly acao: AcaoAnuncioLi };
  'falha-interna': { readonly acao: AcaoAnuncioLi };
  valvula: { readonly acao: AcaoAnuncioLi };
  fila: SemParams;
  credencial: { readonly conta: string };
  /** The task's own look at the ERP found problems. */
  conferencia: { readonly acao: AcaoAnuncioLi };
  /** Only variations that were already in the store failed. */
  'com-problemas': { readonly n: number };
  /** The main product's body could not be built from the store's own values alone: nothing sent. */
  'sem-copia-segura': { readonly rotulo: string; readonly acao: AcaoAnuncioLi };
}

/** How a stopped job leaves the store. */
const COMO_FICOU: Readonly<Record<AcaoAnuncioLi, string>> = {
  enviar: 'O que já foi criado e não terminou continua oculto. ',
  pausar: 'O produto ainda pode estar à venda. ',
  reativar: '',
};

const continuar = (acao: AcaoAnuncioLi) =>
  acao === ACAO_ANUNCIO_LI.pausar
    ? `${COMO_FICOU[acao]}Clique em Pausar de novo.`
    : `Clique em ${ROTULO_ACAO[acao]} para continuar.`;

/** The sentence of a hidden variation's price (`oQue` `O preço`) or stock that did not arrive. */
const naoChegou = (oQue: string) => (p: ParamsNaoChegouLi) =>
  `${p.rotulo} foi criado e está ${p.visivel === true ? 'visível na loja' : 'oculto'}. ` +
  `${oQue} não chegou: ${p.motivo}. ` +
  (p.depois === undefined ? 'Corrija e clique em Enviar.' : FECHO_NAO_CHEGOU[p.depois]);

const TEXTOS_ANUNCIO: { readonly [C in CodigoAnuncioLi]: (p: ParamsAnuncioLi[C]) => string } = {
  'categoria-inexistente': (p) =>
    `A categoria ${p.nome} não existe mais na loja ${p.conta}. ` +
    'Escolha outra e envie de novo. Nada foi enviado.',
  'marca-inexistente': (p) =>
    `A marca ${p.nome} não existe mais na loja ${p.conta}. ` +
    'Escolha outra e envie de novo. Nada foi enviado.',
  'sku-ja-existe': (p) =>
    `O SKU ${p.sku} já existe na loja (produto ${String(p.id)}). ` +
    'Para usar esse produto, importe com "Só vincular".',
  'sku-na-lixeira': (p) =>
    `O SKU ${p.sku} está na lixeira da loja (produto ${String(p.id)}). ` +
    'Restaure o produto e importe com "Só vincular", ou apague-o de vez no painel da loja.',
  'opcao-ja-existe': (p) =>
    `A loja já tem uma variação com as mesmas opções de ${p.rotulo}: produto ${String(p.id)}` +
    `${p.sku === null ? '' : `, SKU ${p.sku}`}. ` +
    'Importe com "Só vincular", ou apague essa variação no painel da loja.',
  'busca-inconclusiva': (p) =>
    `A loja não respondeu de forma clara à busca pelo SKU ${p.sku}. ` +
    'Nada foi criado. Tente de novo mais tarde.',
  'criacao-incerta': (p) =>
    `Não sabemos se ${p.sku} foi criado na loja. ` +
    'Procure pelo SKU no painel da loja, também na lixeira. ' +
    'Se existir, importe com "Só vincular". ' +
    'Se não existir, marque "Já procurei no painel" e envie de novo.',
  'sku-diferente': (p) =>
    `Na loja, o produto ${String(p.id)} ` +
    `${p.naLoja === null ? 'não tem SKU' : `tem o SKU ${p.naLoja}`}; no ERP é ${p.noErp}. ` +
    'Se o SKU mudou no ERP, altere também no painel da loja e envie de novo. ' +
    'Se não mudou, o vínculo pode estar errado: confira.',
  'produto-nao-encontrado': (p) =>
    `${p.rotulo}: o produto ${String(p.id)} não existe mais na loja. ` +
    (p.pai
      ? 'Desvincule o produto inteiro e envie de novo para criá-lo.'
      : 'Desvincule esta variação e envie de novo para criá-la.'),
  'produto-removido': (p) =>
    `${p.rotulo}: o produto ${String(p.id)} está na lixeira da loja. ` +
    'Restaure no painel da loja e tente de novo.',
  'produto-bloqueado': (p) =>
    `${p.rotulo}: o produto ${String(p.id)} está bloqueado na loja. ` +
    'Desbloqueie no painel da loja, ou fale com a Loja Integrada, e tente de novo.',
  'familia-diferente': (p) =>
    p.pai
      ? `Na loja, ${p.rotulo} não é um produto com variações. Para criar um novo, mude o SKU ` +
        'do antigo no painel da loja, desvincule o produto inteiro no ERP e envie de novo.'
      : `Na loja, ${p.rotulo} pertence a outro produto. ` +
        'Desvincule esta variação e importe com "Só vincular".',
  'grades-diferentes': () =>
    'Os grupos de variações do ERP não são os mesmos do produto na loja. ' +
    'A Loja Integrada não permite trocar os grupos de um produto publicado. ' +
    'Volte os grupos, ou crie um produto novo.',
  'preco-nao-chegou': naoChegou('O preço'),
  'estoque-nao-chegou': naoChegou('O estoque'),
  'filho-sem-preco': (p) =>
    `A variação ${p.rotulo} está visível na loja sem preço. O produto continua oculto. ` +
    'Veja se ela tem preço no ERP e use "Enviar preços", ou oculte a variação no painel da loja. ' +
    'Depois tente de novo.',
  'filho-sem-estoque-gerenciado': (p) =>
    `A variação ${p.rotulo} está visível na loja sem controle de estoque. ` +
    'O produto continua oculto. Veja se ela tem estoque no ERP e use "Enviar estoque", ' +
    'ou oculte a variação no painel da loja. Depois tente de novo.',
  'sem-fotos': () =>
    'Nenhuma foto do produto enviada pelo ERP está na loja. O produto continua oculto. ' +
    'Se houver um aviso sobre as fotos neste envio, siga o que ele pede. ' +
    'Depois, clique em Enviar de novo.',
  'recusado-pela-loja': (p) =>
    p.foto === undefined
      ? `A loja recusou ${p.rotulo} (erro ${String(p.status)}). ` +
        'Se for um produto novo, veja se o SKU já existe no painel da loja, também na lixeira. ' +
        'Se já estava na loja, confira o nome, o peso, as medidas, a categoria e a marca, ' +
        'e tente de novo.'
      : `A loja não apagou uma foto ${p.foto} de ${p.rotulo} (erro ${String(p.status)}). ` +
        'Apague essa foto no painel da loja e envie de novo.',
  'dado-perdido': (p) =>
    `O campo ${ROTULO_CAMPO_PRODUTO_LI[p.campo]} de ${p.rotulo} mudou na loja durante o envio. ` +
    'Pode ter sido o nosso envio ou alguém no painel. ' +
    'O envio parou. Confira no painel da loja antes de enviar de novo.',
  'loja-nao-respondeu': (p) => `A loja não respondeu. ${continuar(p.acao)}`,
  'falha-interna': (p) => `Uma falha interna parou o trabalho. ${continuar(p.acao)}`,
  valvula: (p) =>
    `O envio à Loja Integrada foi desligado no meio. ${COMO_FICOU[p.acao]}` +
    'Tente de novo quando ele voltar.',
  fila: () => 'Não foi possível começar. Tente de novo.',
  credencial: textoCredencial,
  conferencia: (p) =>
    `A conferência encontrou problemas. ${COMO_FICOU[p.acao]}` +
    `Corrija os itens da lista e clique em ${ROTULO_ACAO[p.acao]}.`,
  'com-problemas': (p) =>
    'O envio terminou, mas ' +
    `${contar(p.n, 'item não foi atualizado', 'itens não foram atualizados')}. Veja a lista.`,
  'sem-copia-segura': (p) =>
    `Não foi possível ${ROTULO_ACAO[p.acao].toLowerCase()} ${p.rotulo} sem arriscar apagar dados ` +
    'da loja, e nada foi enviado. Confira o produto no painel da loja.',
};

export function mensagemAnuncioLi<C extends CodigoAnuncioLi>(
  codigo: C,
  params: ParamsAnuncioLi[C],
): string {
  return TEXTOS_ANUNCIO[codigo](params);
}

/**
 * Whether an open `lojaIntegradaAnuncioStatus` row lost nothing: raised by a Pausar or a Reativar
 * (its `params.acao`) with a code that is text and not `dado-perdido` (its `params.codigo`). Only
 * such a row may a Pausar or a Reativar close or overwrite; any other, an unreadable one included,
 * keeps its text until an Enviar ends well.
 */
export function avisoAnuncioDeStatusLi(params: unknown): boolean {
  if (typeof params !== 'object' || params === null) return false;
  const acao: unknown = Reflect.get(params, 'acao');
  const codigo: unknown = Reflect.get(params, 'codigo');
  return (
    (acao === ACAO_ANUNCIO_LI.pausar || acao === ACAO_ANUNCIO_LI.reativar) &&
    typeof codigo === 'string' &&
    codigo !== CODIGO_ANUNCIO_LI.dadoPerdido
  );
}

/**
 * What a listing route says of a click. No job began: a running one, a card changed since the page
 * was opened, a write that kept losing, a document that does not read. For each product of a click
 * on many: its job is queued, or may be. And an unlink that deleted only some of the links.
 */
export const MENSAGEM_INICIO_ANUNCIO_LI = {
  emAndamento:
    'Nada foi feito: já havia uma ação em andamento para este produto nesta loja. Quando ela terminar, tente de novo.',
  fichaDesatualizada: 'O cadastro deste cartão mudou. Recarregue a página.',
  emConflito: 'O anúncio foi alterado por outra ação ao mesmo tempo. Tente de novo.',
  documentoIlegivel:
    'O registro deste anúncio não pode ser lido, e nada pode ser feito com ele. Avise o suporte.',
  pausaNaFila: 'Pedido de pausa na fila. O cartão do produto mostra o resultado.',
  reativacaoNaFila: 'Pedido para voltar à loja na fila. O cartão do produto mostra o resultado.',
  simulacaoNaFila: 'Na fila em modo de teste: nada será gravado na loja.',
  semConfirmacao: 'Não foi possível confirmar: a ação pode ter entrado na fila. Repetir é seguro.',
  desvinculoParcial:
    'Só parte dos vínculos foi removida: outra ação alterou um deles ao mesmo tempo. Desvincule de novo para terminar.',
} as const;

/** The codes whose own sentence already says how a stopped job leaves the store. */
const DIZEM_COMO_FICOU: ReadonlySet<CodigoAnuncioLi> = new Set<CodigoAnuncioLi>([
  CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
  CODIGO_ANUNCIO_LI.falhaInterna,
  CODIGO_ANUNCIO_LI.valvula,
  CODIGO_ANUNCIO_LI.conferencia,
]);

/**
 * How a job of `acao` that ended with `codigo` is told to a person. A Pausar that did not end well
 * always says the product may still be on sale.
 */
export function mensagemDoFimAnuncioLi<C extends CodigoAnuncioLi>(
  acao: AcaoAnuncioLi,
  codigo: C,
  params: ParamsAnuncioLi[C],
): string {
  const texto = mensagemAnuncioLi(codigo, params);
  return acao === ACAO_ANUNCIO_LI.pausar && !DIZEM_COMO_FICOU.has(codigo)
    ? `${texto} ${COMO_FICOU.pausar.trimEnd()}`
    : texto;
}

/**
 * Why the price or the stock of a variation a publish holds hidden did not arrive: the `motivo` of
 * `preco-nao-chegou` and `estoque-nao-chegou`, written by {@link motivoNaoChegouLi}.
 */
export const motivoNaoChegouLiSchema = z.enum([
  'desligado',
  'configuracao',
  'sem-tabela',
  'sem-deposito',
  'conta-mudou',
  'conta',
  'credencial',
  'chamadas-desligadas',
  'vinculo',
  'sem-preco-no-erp',
  'estoque-indeciso',
  'leitura',
  'sem-copia',
  'removido-ou-bloqueado',
  'recusado',
  'preco-zerado',
  'estoque-sem-controle',
  'nao-confirmado',
  'variacao-suspeita',
]);
export type MotivoNaoChegouLi = z.infer<typeof motivoNaoChegouLiSchema>;

/** Named members of {@link motivoNaoChegouLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_NAO_CHEGOU_LI = {
  desligado: 'desligado',
  configuracao: 'configuracao',
  semTabela: 'sem-tabela',
  semDeposito: 'sem-deposito',
  contaMudou: 'conta-mudou',
  conta: 'conta',
  credencial: 'credencial',
  chamadasDesligadas: 'chamadas-desligadas',
  vinculo: 'vinculo',
  semPrecoNoErp: 'sem-preco-no-erp',
  estoqueIndeciso: 'estoque-indeciso',
  leitura: 'leitura',
  semCopia: 'sem-copia',
  removidoOuBloqueado: 'removido-ou-bloqueado',
  recusado: 'recusado',
  precoZerado: 'preco-zerado',
  estoqueSemControle: 'estoque-sem-controle',
  naoConfirmado: 'nao-confirmado',
  variacaoSuspeita: 'variacao-suspeita',
} as const satisfies Record<string, MotivoNaoChegouLi>;

/** What the send carried, for a store that has not confirmed it. */
const ENVIADO_DO_FLUXO: Readonly<Record<FluxoDoAnuncioLi, string>> = {
  preco: 'o preço enviado',
  estoque: 'o estoque enviado',
};

const CLAUSULA_NAO_CHEGOU: {
  readonly [M in MotivoNaoChegouLi]: (fluxo: FluxoDoAnuncioLi) => string;
} = {
  desligado: MOTIVO_FLUXO.desligado,
  configuracao: () => 'a configuração do envio não pôde ser lida',
  'sem-tabela': MOTIVO_FLUXO['sem-tabela'],
  'sem-deposito': MOTIVO_FLUXO['sem-deposito'],
  'conta-mudou': () => 'a tabela de preços ou o depósito da conta mudou durante o envio',
  conta: () => 'a conta da Loja Integrada não existe mais ou está inativa',
  credencial: () => 'a credencial da conta precisa ser revista',
  'chamadas-desligadas': () => 'as chamadas à Loja Integrada estão desligadas',
  vinculo: () => 'o produto no ERP ou o vínculo dele com a loja mudou',
  'sem-preco-no-erp': () => 'o ERP não tem um preço que a loja possa mostrar',
  'estoque-indeciso': () => 'o estoque do ERP não pôde ser decidido',
  leitura: () => 'a loja não deixou ler o produto',
  'sem-copia': () =>
    'não foi possível guardar uma cópia do que a loja tem antes de enviar; ' +
    'confira o produto no painel da loja',
  'removido-ou-bloqueado': () => 'o produto foi removido ou bloqueado na loja',
  recusado: () => 'a loja recusou o envio',
  'preco-zerado': () => 'a loja ficou com a variação sem preço',
  'estoque-sem-controle': () => 'a loja ficou sem controle do estoque da variação',
  'nao-confirmado': (fluxo) => `a loja não confirmou ${ENVIADO_DO_FLUXO[fluxo]}`,
  'variacao-suspeita': () =>
    'o preço ou a promoção do ERP está muito abaixo do que a loja tem; ' +
    'confira os dois e, se estiverem certos, deixe-os iguais no painel da loja',
};

/** The `motivo` clause of `preco-nao-chegou` (`fluxo` `preco`) or of `estoque-nao-chegou`. */
export function motivoNaoChegouLi(fluxo: FluxoDoAnuncioLi, motivo: MotivoNaoChegouLi): string {
  return CLAUSULA_NAO_CHEGOU[motivo](fluxo);
}

/**
 * The reasons the operator has nothing to correct for: the send waits for a switch or a valve
 * (`esperar`), or the store has not confirmed what was sent and the next Enviar reads it again
 * (`repetir`).
 */
const DEPOIS_DO_NAO_CHEGOU: Readonly<Partial<Record<MotivoNaoChegouLi, DepoisDoNaoChegouLi>>> = {
  [MOTIVO_NAO_CHEGOU_LI.desligado]: 'esperar',
  [MOTIVO_NAO_CHEGOU_LI.chamadasDesligadas]: 'esperar',
  [MOTIVO_NAO_CHEGOU_LI.naoConfirmado]: 'repetir',
};

/**
 * The params of `preco-nao-chegou` (`fluxo` `preco`) or of `estoque-nao-chegou`: the clause of
 * `motivo`; `visivel`, whether the store's read showed the variation; and what the sentence asks
 * for when there is nothing to correct.
 */
export function paramsNaoChegouLi(
  fluxo: FluxoDoAnuncioLi,
  motivo: MotivoNaoChegouLi,
  rotulo: string,
  visivel: boolean,
): ParamsNaoChegouLi {
  const depois = DEPOIS_DO_NAO_CHEGOU[motivo];
  return {
    rotulo,
    motivo: motivoNaoChegouLi(fluxo, motivo),
    visivel,
    ...(depois === undefined ? {} : { depois }),
  };
}

/* -------------------------------------------------------------------------- */
/*                                     Notes                                   */
/* -------------------------------------------------------------------------- */

/** What a person should know about a send that went on. */
export const codigoNotaAnuncioLiSchema = z.enum([
  'na-fila',
  'fluxo-nao-enviado',
  'fila-recusou',
  'novas-com-zero',
  'sem-estoque-no-erp',
  'trocado-na-loja',
  'vazio-no-erp',
  'nome-cortado',
  'tabela-nao-encontrada',
  'muitas-fotos',
  'fotos-recusadas',
  'foto-sem-arquivo',
  'poucos-arquivos',
  'sem-fotos-no-erp',
  'loja-nao-guardou',
  'ja-fora-da-loja',
  'kit-amanha',
  'simulacao',
  'sobras-na-loja',
  'pode-existir-oculto',
  'opcoes-diferentes',
]);
export type CodigoNotaAnuncioLi = z.infer<typeof codigoNotaAnuncioLiSchema>;

/** Named members of {@link codigoNotaAnuncioLiSchema} — see `delfrance/prefer-schema-enum`. */
export const CODIGO_NOTA_ANUNCIO_LI = {
  naFila: 'na-fila',
  fluxoNaoEnviado: 'fluxo-nao-enviado',
  filaRecusou: 'fila-recusou',
  novasComZero: 'novas-com-zero',
  semEstoqueNoErp: 'sem-estoque-no-erp',
  trocadoNaLoja: 'trocado-na-loja',
  vazioNoErp: 'vazio-no-erp',
  nomeCortado: 'nome-cortado',
  tabelaNaoEncontrada: 'tabela-nao-encontrada',
  muitasFotos: 'muitas-fotos',
  fotosRecusadas: 'fotos-recusadas',
  fotoSemArquivo: 'foto-sem-arquivo',
  poucosArquivos: 'poucos-arquivos',
  semFotosNoErp: 'sem-fotos-no-erp',
  lojaNaoGuardou: 'loja-nao-guardou',
  jaForaDaLoja: 'ja-fora-da-loja',
  kitAmanha: 'kit-amanha',
  simulacao: 'simulacao',
  sobrasNaLoja: 'sobras-na-loja',
  podeExistirOculto: 'pode-existir-oculto',
  opcoesDiferentes: 'opcoes-diferentes',
} as const satisfies Record<string, CodigoNotaAnuncioLi>;

type MotivoFluxoNaoEnviadoLi = 'desligado' | 'sem-tabela' | 'sem-deposito';

/**
 * What stands after the store refused photos. Fewer than half refused: `outras-na-loja`. Half or
 * more: the old set stays (`antigas-mantidas`), or there was none (`so-as-outras`, `sem-foto`).
 */
export type ResultadoFotosRecusadasLi =
  | 'outras-na-loja'
  | 'antigas-mantidas'
  | 'so-as-outras'
  | 'sem-foto';

/**
 * How a note names one photo, by where the ERP keeps it: a variation's own (`de SKU-A`), the main
 * product's k-th (`nº 3`, counted from 1), the size chart's, or the i-th of the list a send offered
 * when the ERP no longer has it.
 */
export function nomeDaFotoLi(
  o:
    | { readonly de: 'filho'; readonly rotulo: string }
    | { readonly de: 'pai'; readonly indice: number }
    | { readonly de: 'tabela' }
    | { readonly de: 'enviada'; readonly indice: number },
): string {
  switch (o.de) {
    case 'filho':
      return `de ${o.rotulo}`;
    case 'pai':
      return `nº ${String(o.indice + 1)}`;
    case 'tabela':
      return 'da tabela de medidas';
    case 'enviada':
      return `nº ${String(o.indice + 1)} da lista enviada`;
  }
}

export interface ParamsNotaAnuncioLi {
  /** One note per flow. `baixar`: the click's "Permitir baixar preços". */
  'na-fila':
    | { readonly fluxo: 'preco'; readonly n: number; readonly baixar: boolean }
    | { readonly fluxo: 'estoque'; readonly n: number };
  'fluxo-nao-enviado': {
    readonly fluxo: FluxoDoAnuncioLi;
    readonly motivo: MotivoFluxoNaoEnviadoLi;
  };
  'fila-recusou': { readonly fluxo: FluxoDoAnuncioLi; readonly skus: readonly string[] };
  'novas-com-zero': { readonly skus: readonly string[] };
  'sem-estoque-no-erp': { readonly skus: readonly string[] };
  /**
   * The comparison texts of the field; `antes`: `null` = the store had none. A yes-or-no field's
   * `true` and `false` read `sim` and `não`.
   */
  'trocado-na-loja': {
    readonly campo: CampoProdutoLi;
    readonly antes: string | null;
    readonly depois: string;
  };
  'vazio-no-erp': { readonly campos: readonly CampoProdutoLi[] };
  'nome-cortado': { readonly skus: readonly string[] };
  'tabela-nao-encontrada': SemParams;
  'muitas-fotos': { readonly n: number };
  'fotos-recusadas': {
    readonly nomes: readonly string[];
    readonly resultado: ResultadoFotosRecusadasLi;
  };
  /** One note per `motivo`. */
  'foto-sem-arquivo': {
    readonly nomes: readonly string[];
    readonly motivo: 'sem-arquivo' | 'nao-e-imagem';
  };
  'poucos-arquivos': SemParams;
  /** `novo`: the product was never shown in the store and has no photo there. */
  'sem-fotos-no-erp': { readonly novo: boolean };
  'loja-nao-guardou': { readonly campos: readonly CampoProdutoLi[] };
  'ja-fora-da-loja': SemParams;
  'kit-amanha': SemParams;
  simulacao: { readonly n: number };
  'sobras-na-loja': { readonly ids: readonly number[] };
  'pode-existir-oculto': { readonly sku: string };
  'opcoes-diferentes': { readonly rotulos: readonly string[] };
}

const O_QUE_VAI: Readonly<Record<FluxoDoAnuncioLi, string>> = {
  preco: 'O preço',
  estoque: 'O estoque',
};

const TROQUE_OU_ESPERE = 'Troque o que foi recusado no ERP, ou espere 24 horas, e envie de novo.';
const RESULTADO_FOTOS: Readonly<Record<ResultadoFotosRecusadasLi, string>> = {
  'outras-na-loja':
    'As outras estão na loja. Para tentar de novo, troque o que foi recusado no ERP e envie.',
  'antigas-mantidas': `A loja ficou com as fotos antigas. ${TROQUE_OU_ESPERE}`,
  'so-as-outras': `Só as outras estão na loja. ${TROQUE_OU_ESPERE}`,
  'sem-foto':
    'O produto está sem fotos na loja. Envie de novo. Se continuar, troque as fotos no ERP.',
};

const TEXTOS_NOTA: {
  readonly [C in CodigoNotaAnuncioLi]: (p: ParamsNotaAnuncioLi[C]) => string;
} = {
  'na-fila': (p) =>
    `${O_QUE_VAI[p.fluxo]} de ${contar(p.n, 'variação', 'variações')} foi para a fila.` +
    (p.fluxo === 'estoque'
      ? ''
      : ` Este envio ${p.baixar ? 'pode baixar preço' : 'não baixa preço'}.`),
  'fluxo-nao-enviado': (p) =>
    `${O_QUE_VAI[p.fluxo]} não foi enviado: ${MOTIVO_FLUXO[p.motivo](p.fluxo)}.`,
  'fila-recusou': (p) =>
    `${O_QUE_VAI[p.fluxo]} de ${lista(p.skus)} não entrou na fila. ` +
    `Use "${p.fluxo === 'preco' ? 'Enviar preços' : 'Enviar estoque'}".`,
  'novas-com-zero': (p) =>
    'Sem estoque no ERP, ' +
    `${contar(p.skus.length, 'variação nova entra', 'variações novas entram')} na loja com zero: ` +
    `${lista(p.skus)}. Para vender, lance o estoque no ERP.`,
  'sem-estoque-no-erp': (p) =>
    `O ERP nunca teve estoque de ${lista(p.skus)}. A loja mantém o número que já tinha.`,
  'trocado-na-loja': (p) =>
    `Trocado na loja: ${ROTULO_CAMPO_PRODUTO_LI[p.campo]}, ` +
    `de ${valorDoCampo(p.campo, p.antes)} para ${valorDoCampo(p.campo, p.depois)}.`,
  'vazio-no-erp': (p) => `Vazio no ERP, a loja manteve o dela: ${listaDeCampos(p.campos)}.`,
  'nome-cortado': (p) =>
    `O nome de ${lista(p.skus)} está cortado em 100 letras no ERP. A loja manteve o nome completo.`,
  'tabela-nao-encontrada': () =>
    'A tabela de medidas deste produto não foi encontrada. ' +
    'A descrição e as fotos da loja não foram mudadas. Escolha a tabela de novo.',
  'muitas-fotos': (p) =>
    `A loja já tem ${contar(p.n, 'foto', 'fotos')} neste produto. ` +
    'Com as novas passaria de 50, então as fotos não foram trocadas. ' +
    'Apague algumas no painel da loja e envie de novo.',
  'fotos-recusadas': (p) =>
    `A loja não aceitou ${contar(p.nomes.length, 'foto', 'fotos')}: ${lista(p.nomes)}. ` +
    RESULTADO_FOTOS[p.resultado],
  'foto-sem-arquivo': (p) => {
    const uma = p.nomes.length === 1;
    const fotos = uma ? 'a foto' : 'as fotos';
    const resto =
      p.motivo === 'sem-arquivo'
        ? `${uma ? 'o arquivo não está' : 'os arquivos não estão'} no ERP. Coloque ${fotos} de novo`
        : `${uma ? 'o arquivo não é uma imagem' : 'os arquivos não são imagens'}. Troque ${fotos}`;
    return `${uma ? 'Foto' : 'Fotos'} ${lista(p.nomes)}: ${resto}.`;
  },
  'poucos-arquivos': () =>
    'Faltam arquivos de muitas fotos no ERP, então nenhuma foto foi enviada à loja. ' +
    'Coloque essas fotos de novo no ERP.',
  'sem-fotos-no-erp': (p) =>
    'Este produto não tem fotos no ERP. ' +
    (p.novo ? 'Ele vai sem foto.' : 'A loja mantém as que tem.'),
  'loja-nao-guardou': (p) =>
    `A loja não guardou como enviamos: ${listaDeCampos(p.campos)}. Confira no painel da loja.`,
  'ja-fora-da-loja': () => 'O produto já está fora da loja.',
  'kit-amanha': () => 'O estoque deste kit passa a acompanhar os componentes a partir de amanhã.',
  // True also of a run that sent something before the valve turned to dry run.
  simulacao: (p) =>
    `Simulação: ${contar(p.n, 'alteração não foi enviada', 'alterações não foram enviadas')}.`,
  'sobras-na-loja': (p) =>
    `A loja tem ${contar(p.ids.length, 'variação', 'variações')} sem vínculo com o ERP: ` +
    `${lista(p.ids)}. Confira no painel da loja.`,
  'pode-existir-oculto': (p) =>
    `Pode existir um produto oculto com o SKU ${p.sku} na loja. ` +
    'Procure pelo SKU no painel da loja.',
  'opcoes-diferentes': (p) =>
    `${lista(p.rotulos)}: as opções na loja são diferentes das do ERP. A loja manteve as dela.`,
};

export function mensagemNotaAnuncioLi<C extends CodigoNotaAnuncioLi>(
  codigo: C,
  params: ParamsNotaAnuncioLi[C],
): string {
  return TEXTOS_NOTA[codigo](params);
}
