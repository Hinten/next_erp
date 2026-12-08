import { z } from 'zod';
import type { AcaoAnuncioLi } from './anuncioLojaIntegrada';
import type { CampoProdutoLi } from './comparacaoProdutoLojaIntegrada';

/**
 * Every sentence a Loja Integrada listing says to a person (master plan step 11), in pt-BR: what is
 * wrong and what to do next. Three lists, each with one total map the compiler checks:
 *
 *  - refusals: found in the ERP, before anything is sent;
 *  - job codes: found in the store's answer. They end the job, or go to its list of problems;
 *  - notes: they never stop a send.
 *
 * `rotulo` is how a produto is named: its SKU, else its name, else its id. A list shows ten items.
 */

/** A code without params takes `{}` and nothing else. */
type SemParams = Readonly<Record<string, never>>;
type FluxoDoAnuncioLi = 'preco' | 'estoque';
type MedidaDoAnuncioLi = 'peso' | 'altura' | 'largura' | 'profundidade';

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
const VINCULOS = 'Inventário › Variações';
const ABA_VARIACOES = 'na aba Variações do produto principal';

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
  'sem-opcoes': { readonly rotulo: string };
  'variante-inexistente': { readonly rotulo: string };
  'variante-sem-opcao': {
    readonly grupo: string;
    readonly variante: string;
    readonly conta: string;
  };
  'vinculos-em-conflito': { readonly grupo: string; readonly conta: string };
  'opcoes-repetidas': { readonly rotulo1: string; readonly rotulo2: string };
  'grupos-diferentes': { readonly rotulo: string };
  'sem-tabela-preco': { readonly conta: string };
  'sem-preco': { readonly rotulo: string; readonly tabela: string };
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
  'familia-quebrada': { readonly rotulo: string; readonly raiz: boolean };
  'id-de-outro-produto': { readonly id: number; readonly nome: string };
  'sem-categoria': SemParams;
  'sem-marca': SemParams;
  'descricao-grande': SemParams;
  'fluxo-fechado': { readonly fluxo: FluxoDoAnuncioLi };
  'nao-vinculado': { readonly conta: string };
  'envio-nao-terminou': SemParams;
}

/** A variation can be unlinked alone. Without the main product's link, every variation breaks. */
const desvincule = (raiz: boolean) =>
  `Desvincule ${raiz ? 'o produto inteiro' : 'esta variação'} e importe de novo com "Só vincular".`;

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
    'Crie ao menos uma na aba Variações do produto (por exemplo, "Único").',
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
  'sem-opcoes': (p) =>
    `A variação ${p.rotulo} não tem opções escolhidas (cor, tamanho...). ` +
    `Escolha as opções ${ABA_VARIACOES}.`,
  'variante-inexistente': (p) =>
    `A variação ${p.rotulo} usa uma opção que não existe mais no ERP. ` +
    `Escolha as opções de novo ${ABA_VARIACOES}.`,
  'variante-sem-opcao': (p) =>
    `Vincule ${p.grupo} › ${p.variante} a uma opção da loja ${p.conta}, em ${VINCULOS}.`,
  'vinculos-em-conflito': (p) =>
    `O grupo ${p.grupo} tem vínculos em conflito com a loja ${p.conta}. Corrija em ${VINCULOS}.`,
  'opcoes-repetidas': (p) =>
    `${p.rotulo1} e ${p.rotulo2} ficariam com as mesmas opções na loja. ` +
    `Confira as opções das duas no produto e os vínculos em ${VINCULOS}.`,
  'grupos-diferentes': (p) =>
    'Todas as variações precisam usar os mesmos grupos na loja, com uma opção de cada. ' +
    `${p.rotulo} está diferente. Confira as opções dela no produto e os vínculos em ${VINCULOS}.`,
  'sem-tabela-preco': (p) =>
    `A conta ${p.conta} não tem tabela de preços. Escolha uma em ${CONTA_LI}.`,
  'sem-preco': (p) =>
    `Falta um preço válido de ${p.rotulo} na tabela ${p.tabela}. Preencha na aba Preço e custo.`,
  'sem-deposito': (p) => `A conta ${p.conta} não tem depósito. Escolha um em ${CONTA_LI}.`,
  'tabela-medidas-ausente': () =>
    'A tabela de medidas deste produto não foi encontrada. ' +
    'Escolha a tabela de novo, ou deixe o campo vazio.',
  'estoque-ambiguo': (p) =>
    `${p.rotulo} tem dois registros de estoque no mesmo depósito. ` +
    'Deixe um só registro nesse depósito e envie de novo.',
  'dois-vinculos': (p) =>
    `${p.rotulo} tem dois vínculos com a loja ${p.conta} (produtos ${lista(p.ids)}). ` +
    desvincule(p.raiz),
  'vinculo-ilegivel': (p) =>
    `O vínculo de ${p.rotulo} com a loja ${p.conta} não é válido. ${desvincule(p.raiz)}`,
  'familia-quebrada': (p) =>
    (p.raiz
      ? `O produto principal ${p.rotulo} está vinculado a uma variação da loja. `
      : `O vínculo de ${p.rotulo} não combina com o do produto principal. `) + desvincule(true),
  'id-de-outro-produto': (p) =>
    `O produto ${String(p.id)} da loja já está vinculado a outro produto do ERP: ${p.nome}. ` +
    'Desvincule um dos dois.',
  'sem-categoria': () => 'Escolha a categoria da Loja Integrada.',
  'sem-marca': () => 'Escolha a marca da Loja Integrada.',
  'descricao-grande': () =>
    'A descrição é grande demais. Reduza o texto, ou apague-o do ERP e edite no painel da loja.',
  'fluxo-fechado': (p) =>
    `Ainda não é possível criar produtos novos por aqui: ${ENVIO_DO_FLUXO[p.fluxo]} está ` +
    'desligado, em teste ou mal configurado. ' +
    'Crie no painel da loja e use a importação "Só vincular".',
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
} as const satisfies Record<string, CodigoAnuncioLi>;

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
  'preco-nao-chegou': { readonly rotulo: string; readonly motivo: string };
  'estoque-nao-chegou': { readonly rotulo: string; readonly motivo: string };
  'filho-sem-preco': { readonly rotulo: string };
  'filho-sem-estoque-gerenciado': { readonly rotulo: string };
  'sem-fotos': SemParams;
  'recusado-pela-loja': { readonly rotulo: string; readonly status: number };
  'dado-perdido': { readonly rotulo: string; readonly campo: CampoProdutoLi };
  'loja-nao-respondeu': { readonly acao: AcaoAnuncioLi };
  'falha-interna': { readonly acao: AcaoAnuncioLi };
  valvula: SemParams;
  fila: SemParams;
  credencial: { readonly conta: string };
  /** The task's own look at the ERP found problems. */
  conferencia: SemParams;
  /** Only variations that were already in the store failed. */
  'com-problemas': { readonly n: number };
}

const continuar = (acao: AcaoAnuncioLi) => `Clique em ${ROTULO_ACAO[acao]} para continuar.`;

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
    'Restaure no painel da loja e envie de novo.',
  'produto-bloqueado': (p) =>
    `${p.rotulo}: o produto ${String(p.id)} está bloqueado na loja. ` +
    'Desbloqueie no painel da loja, ou fale com a Loja Integrada, e envie de novo.',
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
  'preco-nao-chegou': (p) =>
    `${p.rotulo} foi criado e está oculto. O preço não chegou: ${p.motivo}. ` +
    'Corrija e clique em Enviar.',
  'estoque-nao-chegou': (p) =>
    `${p.rotulo} foi criado e está oculto. O estoque não chegou: ${p.motivo}. ` +
    'Corrija e clique em Enviar.',
  'filho-sem-preco': (p) =>
    `A variação ${p.rotulo} está visível na loja sem preço. O produto continua oculto. ` +
    'Veja se ela tem preço no ERP e use "Enviar preços", ou oculte a variação no painel da loja. ' +
    'Depois tente de novo.',
  'filho-sem-estoque-gerenciado': (p) =>
    `A variação ${p.rotulo} está visível na loja sem controle de estoque. ` +
    'O produto continua oculto. Veja se ela tem estoque no ERP e use "Enviar estoque", ' +
    'ou oculte a variação no painel da loja. Depois tente de novo.',
  'sem-fotos': () =>
    'Nenhuma foto do produto foi aceita pela loja. O produto continua oculto. ' +
    'Clique em Enviar para tentar de novo. Se continuar, troque as fotos no ERP.',
  'recusado-pela-loja': (p) =>
    `A loja recusou ${p.rotulo} (erro ${String(p.status)}). ` +
    'Se for um produto novo, veja se o SKU já existe no painel da loja, também na lixeira.',
  'dado-perdido': (p) =>
    `O campo ${ROTULO_CAMPO_PRODUTO_LI[p.campo]} de ${p.rotulo} mudou na loja durante o envio. ` +
    'Pode ter sido o nosso envio ou alguém no painel. ' +
    'O envio parou. Confira no painel da loja antes de enviar de novo.',
  'loja-nao-respondeu': (p) => `A loja não respondeu. ${continuar(p.acao)}`,
  'falha-interna': (p) => `O envio parou por uma falha interna. ${continuar(p.acao)}`,
  valvula: () =>
    'O envio à Loja Integrada foi desligado no meio. ' +
    'O que já foi criado e não terminou continua oculto. Tente de novo quando ele voltar.',
  fila: () => 'Não foi possível iniciar o envio. Tente de novo.',
  credencial: textoCredencial,
  conferencia: () =>
    'O envio parou na conferência. Corrija os itens da lista e clique em Enviar. ' +
    'O que já foi criado e não terminou continua oculto.',
  'com-problemas': (p) =>
    'O envio terminou, mas ' +
    `${contar(p.n, 'item não foi atualizado', 'itens não foram atualizados')}. Veja a lista.`,
};

export function mensagemAnuncioLi<C extends CodigoAnuncioLi>(
  codigo: C,
  params: ParamsAnuncioLi[C],
): string {
  return TEXTOS_ANUNCIO[codigo](params);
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
type ResultadoFotosRecusadasLi =
  | 'outras-na-loja'
  | 'antigas-mantidas'
  | 'so-as-outras'
  | 'sem-foto';

export interface ParamsNotaAnuncioLi {
  /** `baixar`: the click's "Permitir baixar preços". */
  'na-fila': { readonly n: number; readonly baixar: boolean };
  'fluxo-nao-enviado': {
    readonly fluxo: FluxoDoAnuncioLi;
    readonly motivo: MotivoFluxoNaoEnviadoLi;
  };
  'fila-recusou': { readonly skus: readonly string[] };
  'novas-com-zero': { readonly skus: readonly string[] };
  'sem-estoque-no-erp': { readonly skus: readonly string[] };
  'trocado-na-loja': {
    readonly campo: CampoProdutoLi;
    readonly antes: string;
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
  'foto-sem-arquivo': { readonly nome: string; readonly motivo: 'sem-arquivo' | 'nao-e-imagem' };
  'poucos-arquivos': SemParams;
  /** `novo`: the product is not in the store yet. */
  'sem-fotos-no-erp': { readonly novo: boolean };
  'loja-nao-guardou': { readonly campos: readonly CampoProdutoLi[] };
  'ja-fora-da-loja': SemParams;
  'kit-amanha': SemParams;
  simulacao: { readonly n: number };
  'sobras-na-loja': { readonly ids: readonly number[] };
  'pode-existir-oculto': { readonly sku: string };
  'opcoes-diferentes': { readonly rotulo: string };
}

const MOTIVO_FLUXO: Readonly<Record<MotivoFluxoNaoEnviadoLi, (fluxo: FluxoDoAnuncioLi) => string>> =
  {
    desligado: (fluxo) => `${ENVIO_DO_FLUXO[fluxo]} está desligado ou em teste.`,
    'sem-tabela': () => `a conta não tem tabela de preços. Escolha uma em ${CONTA_LI}.`,
    'sem-deposito': () => `a conta não tem depósito. Escolha um em ${CONTA_LI}.`,
  };

const TROQUE_OU_ESPERE = 'Troque essas fotos no ERP, ou espere 24 horas, e envie de novo.';
const RESULTADO_FOTOS: Readonly<Record<ResultadoFotosRecusadasLi, string>> = {
  'outras-na-loja':
    'As outras estão na loja. Para tentar de novo, troque essas fotos no ERP e envie.',
  'antigas-mantidas': `A loja ficou com as fotos antigas. ${TROQUE_OU_ESPERE}`,
  'so-as-outras': `Só as outras estão na loja. ${TROQUE_OU_ESPERE}`,
  'sem-foto':
    'O produto está sem fotos na loja. Envie de novo. Se continuar, troque as fotos no ERP.',
};

const TEXTOS_NOTA: {
  readonly [C in CodigoNotaAnuncioLi]: (p: ParamsNotaAnuncioLi[C]) => string;
} = {
  'na-fila': (p) =>
    `Preço e estoque de ${contar(p.n, 'variação', 'variações')} foram para a fila. ` +
    `Este envio ${p.baixar ? 'pode baixar preço' : 'não baixa preço'}.`,
  'fluxo-nao-enviado': (p) =>
    `${p.fluxo === 'preco' ? 'O preço' : 'O estoque'} não foi enviado: ` +
    MOTIVO_FLUXO[p.motivo](p.fluxo),
  'fila-recusou': (p) =>
    `Preço e estoque de ${lista(p.skus)} não entraram na fila. ` +
    'Use "Enviar preços" e "Enviar estoque".',
  'novas-com-zero': (p) =>
    'Sem estoque no ERP, ' +
    `${contar(p.skus.length, 'variação nova entra', 'variações novas entram')} na loja com zero: ` +
    `${lista(p.skus)}. Para vender, lance o estoque no ERP.`,
  'sem-estoque-no-erp': (p) =>
    `O ERP nunca teve estoque de ${lista(p.skus)}. A loja mantém o número que já tinha.`,
  'trocado-na-loja': (p) =>
    `Trocado na loja: ${ROTULO_CAMPO_PRODUTO_LI[p.campo]}, de ${p.antes} para ${p.depois}.`,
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
  'foto-sem-arquivo': (p) =>
    p.motivo === 'sem-arquivo'
      ? `Foto ${p.nome}: o arquivo não está no ERP. Coloque a foto de novo na aba Fotos do produto.`
      : `Foto ${p.nome}: o arquivo não é uma imagem. Troque a foto na aba Fotos do produto.`,
  'poucos-arquivos': () =>
    'Faltam arquivos de muitas fotos no ERP, então as fotos da loja não foram trocadas. ' +
    'Coloque essas fotos de novo na aba Fotos do produto.',
  'sem-fotos-no-erp': (p) =>
    'Este produto não tem fotos no ERP. ' +
    (p.novo ? 'Ele vai sem foto.' : 'A loja mantém as que tem.'),
  'loja-nao-guardou': (p) =>
    `A loja não guardou como enviamos: ${listaDeCampos(p.campos)}. Confira no painel da loja.`,
  'ja-fora-da-loja': () => 'O produto já está fora da loja.',
  'kit-amanha': () => 'O estoque deste kit passa a acompanhar os componentes a partir de amanhã.',
  simulacao: (p) => `Simulação: ${contar(p.n, 'alteração', 'alterações')}. Nada foi enviado.`,
  'sobras-na-loja': (p) =>
    `A loja tem ${contar(p.ids.length, 'variação', 'variações')} sem vínculo com o ERP: ` +
    `${lista(p.ids)}. Confira no painel da loja.`,
  'pode-existir-oculto': (p) =>
    `Pode existir um produto oculto com o SKU ${p.sku} na loja. ` +
    'Procure pelo SKU no painel da loja.',
  'opcoes-diferentes': (p) =>
    `${p.rotulo}: as opções na loja são diferentes das do ERP. A loja manteve as dela.`,
};

export function mensagemNotaAnuncioLi<C extends CodigoNotaAnuncioLi>(
  codigo: C,
  params: ParamsNotaAnuncioLi[C],
): string {
  return TEXTOS_NOTA[codigo](params);
}
