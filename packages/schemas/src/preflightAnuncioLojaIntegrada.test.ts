import { describe, expect, it } from 'vitest';

import {
  ACAO_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  MAX_BYTES_DESCRICAO_LI,
  MAX_VARIACOES_LI,
  codigoRecusaAnuncioLiSchema,
  opcoesResolvidasLi,
  preflightEnviarLi,
  preflightStatusLi,
  recusasDoMembroAnuncioLi,
  rotuloDoProdutoErpLi,
  varianteFakePath,
  type CodigoRecusaAnuncioLi,
  type ContaDoPreflightLi,
  type DimensoesEfetivas,
  type EntradaEnviarLi,
  type GrupoDoPreflightLi,
  type MembroDoPreflightLi,
  type RecusaAnuncioLi,
} from './index';

/**
 * The listing pre-flight (Loja Integrada step 11). `CASOS` holds one refusing case and one passing
 * neighbour for every refusal code; the whole answer is compared, so a rule that speaks when it
 * should not reds another rule's case.
 */

const R = CODIGO_RECUSA_ANUNCIO_LI;

/* -------------------------------------------------------------------------- */
/*                                  Builders                                   */
/* -------------------------------------------------------------------------- */

type Dados = Readonly<Record<string, unknown>>;

const MEDIDAS = { pesoBrutoKg: 0.3, alturaCm: 4, larguraCm: 20, profundidadeCm: 30 };
const SEM_MEDIDAS = { pesoBrutoKg: null, alturaCm: null, larguraCm: null, profundidadeCm: null };

const link = (id: unknown, pai: unknown = null, resto: Dados = {}) => ({
  contaLojaIntegrada: 'documents/integracao/conta-1',
  id,
  paiProdutoIntegradaId: pai,
  removido: false,
  ...resto,
});

const membro = (
  id: string,
  dados: Dados,
  resto: Partial<MembroDoPreflightLi> = {},
): MembroDoPreflightLi => ({
  id,
  dados,
  links: [],
  estoquesAmbiguos: [],
  outroDono: null,
  dimensoesKit: null,
  ...resto,
});

const raiz = (dados: Dados = {}, resto: Partial<MembroDoPreflightLi> = {}) =>
  membro(
    'prod-pai',
    {
      paiId: null,
      nome: 'Camisa',
      sku: 'CAMISA',
      precos: { 'tab-varejo': { valor: 50 } },
      ...MEDIDAS,
      ...dados,
    },
    resto,
  );

const azul = varianteFakePath('cor', 'azul');
const verde = varianteFakePath('cor', 'verde');
const tamanhoP = varianteFakePath('tamanho', 'p');

/** A child with no measure and no price of its own: both come from the main product. */
const filho = (
  nome: string,
  variacoesUid: unknown,
  dados: Dados = {},
  resto: Partial<MembroDoPreflightLi> = {},
) =>
  membro(
    `prod-${nome}`,
    { paiId: 'prod-pai', nome: `Camisa ${nome}`, sku: `CAMISA-${nome}`, variacoesUid, ...dados },
    resto,
  );

const AZUL = filho('azul', [azul]);
const VERDE = filho('verde', [verde]);

const entradaDeGrade = (
  conta: string,
  gradeId: number,
  opcoes: readonly (readonly [number, string])[],
) => ({
  name: null,
  grade_id: gradeId,
  integracaoLiId: conta,
  variationOptions: opcoes.map(([li_option_id, variante]) => ({
    li_option_id,
    li_option_name: null,
    arakene_variation_id: [variante],
  })),
});

const COR: GrupoDoPreflightLi = {
  id: 'cor',
  nome: 'Cor',
  variantesIds: ['azul', 'verde', 'roxo'],
  nomesDasVariantes: { azul: 'Azul', verde: 'Verde', roxo: 'Roxo' },
  linksVariacoesli: [
    entradaDeGrade('conta-1', 10, [
      [101, 'azul'],
      [102, 'verde'],
    ]),
  ],
};
const TAMANHO: GrupoDoPreflightLi = {
  id: 'tamanho',
  nome: 'Tamanho',
  variantesIds: ['p'],
  nomesDasVariantes: { p: 'P' },
  linksVariacoesli: [entradaDeGrade('conta-1', 9, [[91, 'p']])],
};
const GRUPOS = [COR, TAMANHO];

const CONTA: ContaDoPreflightLi = {
  id: 'conta-1',
  nome: 'Loja Teste',
  ativo: true,
  tabelaNormalId: 'tab-varejo',
  tabelaNormalNome: 'Varejo',
  tabelaPromocionalId: null,
  tabelaPromocionalNome: null,
  temDeposito: true,
};

const FICHA_VAZIA = { categorias: null, marca: null, destaque: null, usado: null, descricao: null };

/** A whole family the store does not have yet, with nothing wrong. */
const NOVA: EntradaEnviarLi = {
  conta: CONTA,
  credencial: 'ok',
  raiz: raiz(),
  filhos: [AZUL, VERDE],
  grupos: GRUPOS,
  ficha: { ...FICHA_VAZIA, categorias: [7], marca: 5 },
  descricaoErp: '<p>Camisa de teste</p>',
  tabela: { tipo: 'sem-tabela' },
  fluxosAbertos: { preco: true, estoque: true },
  simulacao: false,
};

const RAIZ_LIGADA = raiz({}, { links: [link(1000)] });
const AZUL_LIGADO = filho('azul', [azul], {}, { links: [link(1001, 1000)] });
const VERDE_LIGADO = filho('verde', [verde], {}, { links: [link(1002, 1000)] });

/** The same family, all of it in the store. */
const LIGADA: EntradaEnviarLi = {
  ...NOVA,
  raiz: RAIZ_LIGADA,
  filhos: [AZUL_LIGADO, VERDE_LIGADO],
};

const enviar = (mudancas: Partial<EntradaEnviarLi>, base = NOVA) =>
  preflightEnviarLi({ ...base, ...mudancas }).recusas;

type EntradaStatus = Parameters<typeof preflightStatusLi>[0];
const STATUS: EntradaStatus = {
  acao: ACAO_ANUNCIO_LI.pausar,
  conta: CONTA,
  credencial: 'ok',
  raiz: RAIZ_LIGADA,
  emAndamento: false,
  primeiraPorTerminar: false,
};
const status = (mudancas: Partial<EntradaStatus>) => preflightStatusLi({ ...STATUS, ...mudancas });

/** Each refusal as `[code, produto to open, sentence]`. */
const resumo = (recusas: readonly RecusaAnuncioLi[]) =>
  recusas.map((r) => [r.codigo, r.produtoId, r.mensagem]);
const codigos = (recusas: readonly RecusaAnuncioLi[]) => recusas.map((r) => r.codigo);

const familiaDe = (n: number): Partial<EntradaEnviarLi> => {
  const ids = Array.from({ length: n }, (_, i) => `v${String(i)}`);
  return {
    filhos: ids.map((v) => filho(v, [varianteFakePath('modelo', v)])),
    grupos: [
      {
        id: 'modelo',
        nome: 'Modelo',
        variantesIds: ids,
        nomesDasVariantes: {},
        linksVariacoesli: [
          entradaDeGrade(
            'conta-1',
            30,
            ids.map((v, i) => [300 + i, v] as const),
          ),
        ],
      },
    ],
  };
};

/** The variante `azul` is in two options of one conta, when `conta` is `conta-1`. */
const corComAzulEmDuasOpcoes = (conta: string): GrupoDoPreflightLi => ({
  ...COR,
  linksVariacoesli: [
    ...(COR.linksVariacoesli as readonly unknown[]),
    entradaDeGrade(conta, 11, [[111, 'azul']]),
  ],
});

/* -------------------------------------------------------------------------- */
/*                                Rule by rule                                 */
/* -------------------------------------------------------------------------- */

interface Caso {
  readonly recusado: readonly RecusaAnuncioLi[];
  readonly produtoId: string | null;
  readonly texto: string;
  /** Almost the same, and it passes. */
  readonly vizinho: readonly RecusaAnuncioLi[];
}

const VINCULE = 'Desvincule esta variação e importe de novo com "Só vincular".';
const VINCULE_TUDO = 'Desvincule o produto inteiro e importe de novo com "Só vincular".';

/**
 * A kit variation (#2358) whose STORED copy is whole (`MEDIDAS`) — the refusals below come from the
 * computed values alone, so a stored box never stands in.
 */
const kitAzulCalculado = (efetivas: DimensoesEfetivas, rotulos: Record<string, string> = {}) =>
  filho(
    'azul',
    [azul],
    { componentesKit: { 'comp-a': { quantidade: 1, limitarEstoque: true, timestamp: null } } },
    { dimensoesKit: { efetivas, rotulos } },
  );
const KIT_CALCULADO: DimensoesEfetivas = {
  origem: 'kit',
  dimensoes: {
    pesoBrutoKg: 0.8,
    pesoLiquidoKg: 0.7,
    alturaCm: 6,
    larguraCm: 21,
    profundidadeCm: 31,
  },
};

const CASOS: Readonly<Record<CodigoRecusaAnuncioLi, Caso>> = {
  'conta-inativa': {
    recusado: enviar({ conta: { ...CONTA, ativo: false } }),
    produtoId: null,
    texto:
      'A conta da Loja Integrada não existe ou está inativa. ' +
      'Confira em Canais de venda › Loja Integrada.',
    vizinho: enviar({}),
  },
  credencial: {
    recusado: enviar({ credencial: 'invalida' }),
    produtoId: null,
    texto:
      'A conta Loja Teste está sem credencial válida. ' +
      'Abra a conta em Canais de venda › Loja Integrada e confira a credencial.',
    vizinho: enviar({ credencial: 'nao-lida' }),
  },
  'produto-ausente': {
    recusado: enviar({ raiz: null, filhos: [] }),
    produtoId: null,
    texto: 'Produto não encontrado. Ele pode ter sido excluído: atualize a página.',
    vizinho: enviar({}),
  },
  'nao-e-raiz': {
    recusado: enviar({ raiz: raiz({ paiId: 'outro-pai' }) }),
    produtoId: 'prod-pai',
    texto: 'Esta é uma variação. Abra o produto principal e faça isso por lá.',
    vizinho: enviar({ raiz: raiz({ paiId: 'prod-pai' }) }),
  },
  'sem-variacoes': {
    recusado: enviar({ filhos: [filho('unica', [])] }),
    produtoId: 'prod-pai',
    texto:
      'Só é possível enviar à Loja Integrada produtos com variações. ' +
      'Na aba Variações do produto, escolha um grupo e uma opção (por exemplo, Tamanho › Único) ' +
      'e clique em "Gerar variações".',
    vizinho: enviar({ filhos: [filho('unica', [azul])] }),
  },
  'variacoes-demais': {
    recusado: enviar(familiaDe(MAX_VARIACOES_LI + 1)),
    produtoId: 'prod-pai',
    texto:
      'Este produto tem 51 variações. A Loja Integrada aceita no máximo 50. ' +
      'Separe as variações em mais de um produto.',
    vizinho: enviar(familiaDe(50)),
  },
  'nome-vazio': {
    recusado: enviar({ filhos: [filho('azul', [azul], { nome: ' ' }), VERDE] }),
    produtoId: 'prod-azul',
    texto: 'CAMISA-azul: preencha o nome.',
    vizinho: enviar({ filhos: [filho('azul', [azul], { nome: 'A' }), VERDE] }),
  },
  'sku-vazio': {
    recusado: enviar({ filhos: [AZUL_LIGADO, filho('verde', [verde], { sku: '  ' })] }, LIGADA),
    produtoId: 'prod-verde',
    texto: 'Camisa verde: preencha o SKU.',
    vizinho: enviar({ filhos: [AZUL_LIGADO, filho('verde', [verde], { sku: '0' })] }, LIGADA),
  },
  'sku-invalido': {
    recusado: enviar({ filhos: [filho('azul', [azul], { sku: 'SKU-A ' }), VERDE] }),
    produtoId: 'prod-azul',
    texto: 'O SKU "SKU-A " não é aceito: use até 255 caracteres, sem espaço no início ou no fim.',
    vizinho: enviar({ filhos: [filho('azul', [azul], { sku: 'SKU A' }), VERDE] }),
  },
  'sku-repetido': {
    recusado: enviar({ filhos: [filho('azul', [azul], { sku: 'CAMISA' }), VERDE] }),
    produtoId: 'prod-azul',
    texto:
      'O SKU CAMISA está repetido neste produto. ' +
      'Cada variação e o produto principal precisam de um SKU próprio.',
    vizinho: enviar({ filhos: [filho('azul', [azul], { sku: 'camisa' }), VERDE] }),
  },
  'medida-faltando': {
    recusado: enviar({ raiz: raiz({ pesoBrutoKg: null, alturaCm: 0 }) }),
    produtoId: 'prod-pai',
    texto: 'CAMISA: preencha o peso bruto e a altura na aba Dimensões e peso.',
    vizinho: enviar({ raiz: raiz({ pesoBrutoKg: 0.1, alturaCm: 0.1 }) }),
  },
  'kit-sem-caixa': {
    recusado: enviar({
      filhos: [
        kitAzulCalculado(
          {
            origem: 'kit',
            dimensoes: {
              ...KIT_CALCULADO.dimensoes,
              alturaCm: null,
              larguraCm: null,
              profundidadeCm: null,
            },
          } as DimensoesEfetivas,
          { 'comp-a': 'COMP-A' },
        ),
        VERDE,
      ],
    }),
    produtoId: 'comp-a',
    texto:
      'COMP-A: preencha a altura, a largura e a profundidade na aba Dimensões e peso. ' +
      'É componente de um kit, e a caixa do kit é calculada pelos componentes: ' +
      'nenhum deles tem as três medidas.',
    vizinho: enviar({ filhos: [kitAzulCalculado(KIT_CALCULADO), VERDE] }),
  },
  'kit-nao-calculavel': {
    recusado: enviar({
      filhos: [
        kitAzulCalculado(
          { origem: 'recusado', motivo: 'ciclo', ids: ['prod-azul', 'prod-azul'] },
          { 'prod-azul': 'CAMISA-azul' },
        ),
        VERDE,
      ],
    }),
    produtoId: 'prod-azul',
    texto:
      'CAMISA-azul está num ciclo de kits (CAMISA-azul › CAMISA-azul): ' +
      'um kit não pode conter a si mesmo, e o peso e a caixa não podem ser calculados. ' +
      'Tire o componente que fecha o ciclo, na aba Kit.',
    vizinho: enviar({ filhos: [kitAzulCalculado(KIT_CALCULADO), VERDE] }),
  },
  'sem-opcoes': {
    recusado: enviar({ filhos: [AZUL, filho('verde', [])] }),
    produtoId: 'prod-verde',
    texto:
      'A variação CAMISA-verde não tem opções escolhidas (cor, tamanho...). ' +
      'Abra essa variação e escolha as opções na aba Variações dela.',
    vizinho: enviar({ filhos: [AZUL, filho('verde', [verde])] }),
  },
  'variante-inexistente': {
    recusado: enviar({ filhos: [AZUL, filho('verde', [varianteFakePath('cor', 'bege')])] }),
    produtoId: 'prod-verde',
    texto:
      'A variação CAMISA-verde usa uma opção que não existe mais no ERP. ' +
      'Abra essa variação e escolha as opções de novo na aba Variações dela.',
    vizinho: enviar({ filhos: [AZUL, filho('verde', ['grupoDeVariacoes/cor/variacoes/verde'])] }),
  },
  'variante-sem-opcao': {
    recusado: enviar({ filhos: [AZUL, filho('roxo', [varianteFakePath('cor', 'roxo')])] }),
    produtoId: null,
    texto: 'Vincule Cor › Roxo a uma opção da loja Loja Teste, em Inventário › Variações.',
    // The same variante on a variation the store already has.
    vizinho: enviar(
      {
        filhos: [
          AZUL_LIGADO,
          filho('roxo', [varianteFakePath('cor', 'roxo')], {}, { links: [link(1003, 1000)] }),
        ],
      },
      LIGADA,
    ),
  },
  'vinculos-em-conflito': {
    recusado: enviar({ grupos: [corComAzulEmDuasOpcoes('conta-1'), TAMANHO] }),
    produtoId: null,
    texto:
      'O grupo Cor tem vínculos em conflito com a loja Loja Teste. ' +
      'Corrija em Inventário › Variações.',
    vizinho: enviar({ grupos: [corComAzulEmDuasOpcoes('conta-2'), TAMANHO] }),
  },
  'opcoes-repetidas': {
    recusado: enviar({ filhos: [filho('anil', [azul]), AZUL_LIGADO] }, LIGADA),
    produtoId: 'prod-anil',
    texto:
      'CAMISA-azul e CAMISA-anil ficariam com as mesmas opções na loja. ' +
      'Abra as duas e confira as opções na aba Variações de cada uma, ' +
      'e os vínculos em Inventário › Variações.',
    vizinho: enviar({ filhos: [filho('anil', [verde]), AZUL_LIGADO] }, LIGADA),
  },
  'grupos-diferentes': {
    recusado: enviar({ filhos: [filho('azul-p', [azul, tamanhoP]), VERDE] }),
    produtoId: 'prod-verde',
    texto:
      'Todas as variações precisam usar os mesmos grupos na loja, com uma opção de cada. ' +
      'CAMISA-verde está diferente. ' +
      'Abra essa variação e confira as opções na aba Variações dela, ' +
      'e os vínculos em Inventário › Variações.',
    vizinho: enviar({
      filhos: [filho('azul-p', [azul, tamanhoP]), filho('verde-p', [tamanhoP, verde])],
    }),
  },
  'sem-tabela-preco': {
    recusado: enviar({ conta: { ...CONTA, tabelaNormalId: null } }),
    produtoId: null,
    texto:
      'A conta Loja Teste não tem tabela de preços. ' +
      'Escolha uma em Canais de venda › Loja Integrada.',
    vizinho: enviar({ conta: { ...CONTA, tabelaNormalId: null } }, LIGADA),
  },
  'sem-preco': {
    recusado: enviar({ raiz: raiz({ precos: { 'tab-varejo': { valor: 0 } } }) }),
    produtoId: 'prod-pai',
    texto: 'Falta um preço válido de CAMISA na tabela Varejo. Preencha na aba Preço e custo.',
    vizinho: enviar({ raiz: raiz({ precos: { 'tab-varejo': { valor: 0.01 } } }) }),
  },
  'sem-deposito': {
    recusado: enviar({ conta: { ...CONTA, temDeposito: false } }),
    produtoId: null,
    texto: 'A conta Loja Teste não tem depósito. Escolha um em Canais de venda › Loja Integrada.',
    vizinho: enviar({ conta: { ...CONTA, temDeposito: false } }, LIGADA),
  },
  'tabela-medidas-ausente': {
    recusado: enviar({ tabela: { tipo: 'nao-encontrada' } }),
    produtoId: 'prod-pai',
    texto:
      'A tabela de medidas deste produto não foi encontrada. ' +
      'Escolha a tabela de novo, ou deixe o campo vazio.',
    vizinho: enviar({ tabela: { tipo: 'nao-encontrada' } }, LIGADA),
  },
  'estoque-ambiguo': {
    recusado: enviar({
      filhos: [
        filho(
          'azul',
          [azul],
          {},
          { estoquesAmbiguos: [{ produtoId: 'prod-azul', rotulo: 'SKU-A' }] },
        ),
        VERDE,
      ],
    }),
    produtoId: 'prod-azul',
    texto:
      'SKU-A tem dois registros de estoque no mesmo depósito, e o ERP não sabe qual vale. ' +
      'Lance a quantidade certa na aba Estoque desse produto, no depósito da conta, ' +
      'e envie de novo.',
    vizinho: enviar(
      {
        filhos: [
          { ...AZUL_LIGADO, estoquesAmbiguos: [{ produtoId: 'prod-azul', rotulo: 'SKU-A' }] },
          VERDE_LIGADO,
        ],
      },
      LIGADA,
    ),
  },
  'dois-vinculos': {
    recusado: enviar(
      { filhos: [{ ...AZUL_LIGADO, links: [link(1003, 1000), link(1001, 1000)] }] },
      LIGADA,
    ),
    produtoId: 'prod-azul',
    texto: `CAMISA-azul tem mais de um vínculo com a loja Loja Teste (produtos 1001 e 1003). ${VINCULE}`,
    vizinho: enviar(
      { filhos: [{ ...AZUL_LIGADO, links: [link(1001, 1000), link(1001, 1000)] }] },
      LIGADA,
    ),
  },
  'vinculo-ilegivel': {
    recusado: enviar({ filhos: [{ ...AZUL_LIGADO, links: [link('1001', 1000)] }] }, LIGADA),
    produtoId: 'prod-azul',
    texto: `O vínculo de CAMISA-azul com a loja Loja Teste não é válido. ${VINCULE}`,
    vizinho: enviar({ filhos: [{ ...AZUL_LIGADO, links: [link(1001, 1000)] }] }, LIGADA),
  },
  'familia-quebrada': {
    recusado: enviar(
      { filhos: [{ ...AZUL_LIGADO, links: [link(1001, 1009)] }, VERDE_LIGADO] },
      LIGADA,
    ),
    produtoId: 'prod-azul',
    texto: `O vínculo de CAMISA-azul não combina com o do produto principal. ${VINCULE}`,
    vizinho: enviar(
      { filhos: [{ ...AZUL_LIGADO, links: [link(1001, '1000')] }, VERDE_LIGADO] },
      LIGADA,
    ),
  },
  'id-de-outro-produto': {
    recusado: enviar(
      { filhos: [{ ...AZUL_LIGADO, outroDono: { id: 'prod-x', nome: 'Boné' } }, VERDE_LIGADO] },
      LIGADA,
    ),
    produtoId: 'prod-azul',
    texto:
      'CAMISA-azul e Boné estão vinculados ao mesmo produto da loja (1001). ' +
      'Desvincule o que estiver errado.',
    vizinho: enviar({}, LIGADA),
  },
  'sem-categoria': {
    recusado: enviar({ ficha: { ...FICHA_VAZIA, marca: 5 } }),
    produtoId: 'prod-pai',
    texto: 'Escolha a categoria da Loja Integrada.',
    vizinho: enviar({ ficha: { ...FICHA_VAZIA, marca: 5 } }, LIGADA),
  },
  'sem-marca': {
    recusado: enviar({ ficha: { ...FICHA_VAZIA, categorias: [7] } }),
    produtoId: 'prod-pai',
    texto: 'Escolha a marca da Loja Integrada.',
    vizinho: enviar({ ficha: { ...FICHA_VAZIA, categorias: [7] } }, LIGADA),
  },
  'descricao-grande': {
    recusado: enviar({ descricaoErp: `<p>${'a'.repeat(MAX_BYTES_DESCRICAO_LI - 6)}</p>` }, LIGADA),
    produtoId: 'prod-pai',
    texto:
      'A descrição é grande demais. ' +
      'Reduza o texto, ou apague-o do ERP e edite no painel da loja.',
    vizinho: enviar({ descricaoErp: `<p>${'a'.repeat(MAX_BYTES_DESCRICAO_LI - 7)}</p>` }, LIGADA),
  },
  'fluxo-fechado': {
    recusado: enviar({ fluxosAbertos: { preco: false, estoque: true } }),
    produtoId: null,
    texto:
      'Ainda não é possível criar produtos novos por aqui: o envio de preços está desligado, ' +
      'em teste ou mal configurado. Crie no painel da loja e use a importação "Só vincular".',
    vizinho: enviar({ fluxosAbertos: { preco: false, estoque: true }, simulacao: true }),
  },
  'nao-vinculado': {
    recusado: status({ raiz: raiz() }),
    produtoId: 'prod-pai',
    texto:
      'Este produto não está vinculado à loja Loja Teste. ' +
      'Envie o produto primeiro, ou importe com "Só vincular".',
    vizinho: status({ raiz: raiz(), emAndamento: true }),
  },
  'envio-nao-terminou': {
    recusado: status({ acao: ACAO_ANUNCIO_LI.reativar, primeiraPorTerminar: true }),
    produtoId: 'prod-pai',
    texto: 'O envio deste produto não terminou. Clique em Enviar com "Mostrar na loja" marcado.',
    vizinho: status({ acao: ACAO_ANUNCIO_LI.pausar, primeiraPorTerminar: true }),
  },
};

describe('every refusal, alone', () => {
  it('the table has a case for each code', () => {
    expect(Object.keys(CASOS).sort()).toEqual([...codigoRecusaAnuncioLiSchema.options].sort());
  });

  it.each(codigoRecusaAnuncioLiSchema.options)(
    '%s: refuses, and its neighbour passes',
    (codigo) => {
      const { recusado, produtoId, texto, vizinho } = CASOS[codigo];
      expect(resumo(recusado)).toEqual([[codigo, produtoId, texto]]);
      expect(resumo(vizinho)).toEqual([]);
    },
  );
});

/* -------------------------------------------------------------------------- */
/*                              Healthy families                               */
/* -------------------------------------------------------------------------- */

describe('a healthy family is never refused', () => {
  const tipos = (e: EntradaEnviarLi) => {
    const { recusas, membros } = preflightEnviarLi(e);
    expect(resumo(recusas)).toEqual([]);
    // Nothing new goes on with an option missing.
    for (const { vinculo, opcoes } of membros.slice(1)) {
      if (vinculo.tipo === 'novo') expect(opcoesResolvidasLi(opcoes)).not.toBeNull();
    }
    return membros.map((m) => [m.produtoId, m.vinculo.tipo]);
  };

  it('all new', () => {
    expect(tipos(NOVA)).toEqual([
      ['prod-pai', 'novo'],
      ['prod-azul', 'novo'],
      ['prod-verde', 'novo'],
    ]);
  });

  it('all linked, with no measure, price table, depósito, open flow, category or brand', () => {
    const semNada: EntradaEnviarLi = {
      ...LIGADA,
      raiz: raiz({ ...SEM_MEDIDAS, precos: null }, { links: [link(1000)] }),
      conta: { ...CONTA, tabelaNormalId: null, temDeposito: false },
      ficha: FICHA_VAZIA,
      descricaoErp: null,
      tabela: { tipo: 'nao-encontrada' },
      fluxosAbertos: { preco: false, estoque: false },
      grupos: [],
      credencial: 'nao-lida',
    };
    expect(tipos(semNada)).toEqual([
      ['prod-pai', 'vinculado'],
      ['prod-azul', 'vinculado'],
      ['prod-verde', 'vinculado'],
    ]);
  });

  it('linked, with one new variation and an empty card', () => {
    expect(tipos({ ...LIGADA, filhos: [AZUL_LIGADO, VERDE], ficha: FICHA_VAZIA })).toEqual([
      ['prod-pai', 'vinculado'],
      ['prod-azul', 'vinculado'],
      ['prod-verde', 'novo'],
    ]);
  });

  it('a kit family, its measures computed from its components (#2358)', () => {
    const kit = { ehKit: true, componentesKit: { 'prod-peca': { quantidade: 2 } } };
    const dimensoes = {
      pesoBrutoKg: 0.6,
      pesoLiquidoKg: 0.5,
      alturaCm: 4,
      larguraCm: 5,
      profundidadeCm: 6,
    };
    const resto = {
      dimensoesKit: { efetivas: { origem: 'kit' as const, dimensoes }, rotulos: {} },
    };
    expect(
      tipos({
        ...NOVA,
        raiz: raiz(kit, resto),
        filhos: [filho('azul', [azul], kit, resto), filho('verde', [verde], kit, resto)],
      }),
    ).toHaveLength(3);
  });

  it('migrated data: odd shapes that are still right', () => {
    const migrada: EntradaEnviarLi = {
      ...LIGADA,
      raiz: raiz(
        { paiId: '', filhoUnicoId: null, precos: { 'tab-varejo': 50 } },
        {
          links: [
            link(1000, undefined, { contaLojaIntegrada: 'integracao/conta-1' }),
            // A draft, a link in the trash and something that is no document.
            link(null),
            link(900, null, { removido: true }),
            null,
          ],
        },
      ),
      filhos: [
        // A text parent id, a missing option list, and a second document of the same link.
        filho('azul', null, {}, { links: [link(1001, '1000')] }),
        filho('verde', [], {}, { links: [link(1002, 1000), link(1002, null)] }),
        // Two linked variations with the same options, and one the store has in the trash.
        filho('anil', [azul], {}, { links: [link(1003, 1000)] }),
        filho('ciano', [azul], {}, { links: [link(1004, 1000, { removido: true })] }),
        // An option the ERP lost.
        filho('bege', [varianteFakePath('cor', 'bege')], {}, { links: [link(1005, 1000)] }),
      ],
    };
    expect(new Set(tipos(migrada).map(([, tipo]) => tipo))).toEqual(new Set(['vinculado']));
  });

  it('two contas: each one sees its own links and its own options', () => {
    const daConta2 = { contaLojaIntegrada: 'documents/integracao/conta-2' };
    const duas: EntradaEnviarLi = {
      ...NOVA,
      raiz: raiz({}, { links: [link(1000), link('lixo', null, daConta2)] }),
      filhos: [AZUL_LIGADO, VERDE_LIGADO],
    };
    expect(tipos(duas).map(([, tipo]) => tipo)).toEqual(['vinculado', 'vinculado', 'vinculado']);

    const naOutra: EntradaEnviarLi = {
      ...LIGADA,
      conta: { ...CONTA, id: 'conta-2' },
      grupos: [
        {
          ...COR,
          linksVariacoesli: [
            ...(COR.linksVariacoesli as readonly unknown[]),
            entradaDeGrade('conta-2', 70, [
              [701, 'azul'],
              [702, 'verde'],
            ]),
          ],
        },
        TAMANHO,
      ],
    };
    expect(tipos(naOutra).map(([, tipo]) => tipo)).toEqual(['novo', 'novo', 'novo']);

    // Linked in both: a variation is compared with the main product of its own conta.
    const nasDuas: EntradaEnviarLi = {
      ...naOutra,
      raiz: raiz({}, { links: [link(1000), link(5000, null, daConta2)] }),
      filhos: [
        filho('azul', [azul], {}, { links: [link(1001, 1000), link(5001, 5000, daConta2)] }),
      ],
    };
    expect(tipos(nasDuas).map(([, tipo]) => tipo)).toEqual(['vinculado', 'vinculado']);
  });
});

/* -------------------------------------------------------------------------- */
/*                               Many problems                                 */
/* -------------------------------------------------------------------------- */

describe('many problems at once', () => {
  it('six different ones come back together, in order, and nothing else does', () => {
    const recusas = enviar({
      raiz: raiz({
        nome: '',
        larguraCm: null,
        profundidadeCm: null,
        propagatePriceToChildren: false,
      }),
      filhos: [
        filho('roxo', [varianteFakePath('cor', 'roxo')], {
          precos: { 'tab-varejo': { valor: 60 } },
        }),
        filho('verde', [verde], { sku: null }),
      ],
      ficha: { ...FICHA_VAZIA, categorias: [7] },
    });
    expect(resumo(recusas)).toEqual([
      ['nome-vazio', 'prod-pai', 'CAMISA: preencha o nome.'],
      ['sku-vazio', 'prod-verde', 'Camisa verde: preencha o SKU.'],
      [
        'medida-faltando',
        'prod-pai',
        'CAMISA: preencha a largura e a profundidade na aba Dimensões e peso.',
      ],
      [
        'variante-sem-opcao',
        null,
        'Vincule Cor › Roxo a uma opção da loja Loja Teste, em Inventário › Variações.',
      ],
      [
        'sem-preco',
        'prod-verde',
        'Falta um preço válido de Camisa verde na tabela Varejo. Preencha na aba Preço e custo.',
      ],
      ['sem-marca', 'prod-pai', 'Escolha a marca da Loja Integrada.'],
    ]);
  });

  it('one code in several members: the main product first, then the children in order', () => {
    const semNome = { nome: '' };
    const recusas = enviar({
      raiz: raiz(semNome),
      filhos: [filho('verde', [verde], semNome), filho('azul', [azul], semNome)],
    });
    expect(recusas.map((r) => r.produtoId)).toEqual(['prod-pai', 'prod-verde', 'prod-azul']);
  });

  it('the first four hide the rest, and no member is judged', () => {
    const { recusas, membros } = preflightEnviarLi({
      ...NOVA,
      conta: { ...CONTA, ativo: false, tabelaNormalId: null },
      credencial: 'invalida',
      raiz: raiz({ paiId: 'outro-pai', nome: '' }),
      ficha: FICHA_VAZIA,
    });
    expect(codigos(recusas)).toEqual([R.contaInativa, R.credencial, R.naoERaiz]);
    expect(membros).toEqual([]);
  });

  it('a conta that does not exist has no credential to fix', () => {
    const recusas = enviar({ conta: null, credencial: 'invalida', raiz: null });
    expect(codigos(recusas)).toEqual([R.contaInativa, R.produtoAusente]);
  });
});

/* -------------------------------------------------------------------------- */
/*                            Who and what is named                            */
/* -------------------------------------------------------------------------- */

describe('a family without variations', () => {
  it('no child at all is the same refusal, and the main product is still judged', () => {
    const recusas = enviar({ raiz: raiz({ nome: '' }), filhos: [] });
    expect(codigos(recusas)).toEqual([R.semVariacoes, R.nomeVazio]);
  });

  it("the ERP's own copy of the product is not judged: nobody edits it", () => {
    const copia = filho('unica', null, { sku: 'CAMISA', nome: '' });
    expect(codigos(enviar({ filhos: [copia] }))).toEqual([R.semVariacoes]);
  });

  it('one child that a person made is a variation without options', () => {
    // The copy has the name of the main product, and its SKU or that SKU with -UN.
    const quem = (dados: Dados) =>
      enviar({ filhos: [filho('unica', [], { ordem: 1, ...dados })] }).map((r) => [
        r.codigo,
        r.produtoId,
      ]);
    for (const sku of ['CAMISA', 'CAMISA-UN']) {
      expect(quem({ nome: 'Camisa', sku })).toEqual([[R.semVariacoes, 'prod-pai']]);
    }
    expect(quem({})).toEqual([[R.semOpcoes, 'prod-unica']]);
    expect(quem({ nome: 'Camisa', sku: 'SKU-A' })).toEqual([[R.semOpcoes, 'prod-unica']]);
    expect(quem({ ordem: null, grupoDeVariacoesUid: ['cor'] })).toEqual([
      [R.semOpcoes, 'prod-unica'],
    ]);
  });

  it('so is one of two, and it changes nothing for the other', () => {
    const recusas = enviar({ filhos: [filho('verde', []), AZUL] });
    expect(recusas.map((r) => [r.codigo, r.produtoId])).toEqual([[R.semOpcoes, 'prod-verde']]);
  });

  it('a linked main product without variations is refused too', () => {
    expect(codigos(enviar({ filhos: [] }, LIGADA))).toEqual([R.semVariacoes]);
    // Its one copy is linked in another conta only.
    const outra = { contaLojaIntegrada: 'documents/integracao/conta-2' };
    const copia = filho('unica', [], {}, { links: [link(5001, 5000, outra)] });
    expect(codigos(enviar({ filhos: [copia] }))).toEqual([R.semVariacoes]);
  });

  it('a main product that names itself as parent is not one of its variations', () => {
    const propria = raiz({ paiId: 'prod-pai' });
    const { recusas, membros } = preflightEnviarLi({
      ...NOVA,
      raiz: propria,
      filhos: [propria, AZUL],
    });
    expect(recusas).toEqual([]);
    expect(membros.map((m) => m.produtoId)).toEqual(['prod-pai', 'prod-azul']);
    expect(codigos(enviar({ raiz: propria, filhos: [propria] }))).toEqual([R.semVariacoes]);
  });

  it('one linked child without options is a variation like any other', () => {
    expect(
      enviar({ filhos: [{ ...AZUL_LIGADO, dados: filho('azul', []).dados }] }, LIGADA),
    ).toEqual([]);
  });
});

describe('name and SKU', () => {
  it('a variation the store already has needs a name and a SKU too', () => {
    const semNada = { ...AZUL_LIGADO, dados: filho('azul', [azul], { nome: '', sku: null }).dados };
    expect(resumo(enviar({ filhos: [semNada, VERDE_LIGADO] }, LIGADA))).toEqual([
      ['nome-vazio', 'prod-azul', 'prod-azul: preencha o nome.'],
      ['sku-vazio', 'prod-azul', 'prod-azul: preencha o SKU.'],
    ]);
  });

  it('255 letters go, 256 do not', () => {
    const com = (n: number) =>
      codigos(enviar({ filhos: [filho('azul', [azul], { sku: 'a'.repeat(n) }), VERDE] }));
    expect(com(255)).toEqual([]);
    expect(com(256)).toEqual([R.skuInvalido]);
  });

  it('a space makes it another SKU, not a repeated one', () => {
    const recusas = enviar({ filhos: [filho('azul', [azul], { sku: ' CAMISA' }), VERDE] });
    expect(codigos(recusas)).toEqual([R.skuInvalido]);
  });

  it('three times the same is said once; two empty ones are not "repeated"', () => {
    const com = (sku: string) =>
      codigos(
        enviar({ filhos: [filho('azul', [azul], { sku }), filho('verde', [verde], { sku })] }),
      );
    expect(com('CAMISA')).toEqual([R.skuRepetido]);
    expect(com('')).toEqual([R.skuVazio, R.skuVazio]);
    expect(com(' ')).toEqual([R.skuVazio, R.skuVazio]);
  });

  it('two variations with one SKU and no name: both names are asked for', () => {
    const igual = { sku: 'SKU-A', nome: '' };
    const recusas = enviar({
      filhos: [filho('azul', [azul], igual), filho('verde', [verde], igual)],
    });
    expect(recusas.map((r) => [r.codigo, r.produtoId])).toEqual([
      [R.nomeVazio, 'prod-azul'],
      [R.nomeVazio, 'prod-verde'],
      [R.skuRepetido, 'prod-verde'],
    ]);
  });

  it('a SKU that is no text is no SKU', () => {
    expect(resumo(enviar({ filhos: [AZUL, filho('verde', [verde], { sku: 7 })] }))).toEqual([
      ['sku-vazio', 'prod-verde', 'Camisa verde: preencha o SKU.'],
    ]);
  });
});

describe('measures', () => {
  it('a new variation of a linked product names the variation, with every field it lacks', () => {
    const recusas = enviar(
      { raiz: raiz(SEM_MEDIDAS, { links: [link(1000)] }), filhos: [AZUL_LIGADO, VERDE] },
      LIGADA,
    );
    expect(resumo(recusas)).toEqual([
      [
        'medida-faltando',
        'prod-verde',
        'CAMISA-verde: preencha o peso bruto, a altura, a largura e a profundidade ' +
          'na aba Dimensões e peso.',
      ],
    ]);
  });

  it('a new main product needs its own, even when every variation has them', () => {
    const recusas = enviar({
      raiz: raiz(SEM_MEDIDAS),
      filhos: [filho('azul', [azul], MEDIDAS), filho('verde', [verde], MEDIDAS)],
    });
    expect(recusas.map((r) => [r.codigo, r.produtoId])).toEqual([[R.medidaFaltando, 'prod-pai']]);
  });
});

describe("measures of a kit (#2358): its components', never its stored copy", () => {
  /** A kit's computed values, as the Admin loader hands them over. */
  const calculado = (
    d: Partial<Record<'alturaCm' | 'larguraCm' | 'profundidadeCm', number | null>> = {},
    rotulos: Record<string, string> = {},
  ) => ({
    efetivas: {
      origem: 'kit' as const,
      dimensoes: {
        pesoBrutoKg: 0.8,
        pesoLiquidoKg: 0.7,
        alturaCm: 6,
        larguraCm: 21,
        profundidadeCm: 31,
        ...d,
      },
    },
    rotulos,
  });
  const SEM_CAIXA = calculado(
    { alturaCm: null, larguraCm: null, profundidadeCm: null },
    { 'comp-a': 'COMP-A', 'comp-b': 'COMP-B' },
  );
  const RECEITA = {
    'comp-a': { quantidade: 1, limitarEstoque: true, timestamp: null },
    'comp-b': { quantidade: 2, limitarEstoque: true, timestamp: null },
  };
  /** A kit variation: its own recipe (no `ehKit` needed on a variation), its stored copy WRONG. */
  const kitAzul = (resto: Partial<MembroDoPreflightLi> = {}) =>
    filho('azul', [azul], { componentesKit: RECEITA, pesoBrutoKg: 99, alturaCm: 99 }, resto);
  const resumoKit = (recusas: readonly RecusaAnuncioLi[]) =>
    recusas.map((r) => [r.codigo, r.produtoId, r.params]);

  it('a new kit with NO stored measure passes on its computed ones', () => {
    const semNada = filho('azul', [azul], { componentesKit: RECEITA, ...SEM_MEDIDAS });
    expect(enviar({ filhos: [{ ...semNada, dimensoesKit: calculado() }, VERDE] })).toEqual([]);
  });

  it('a new kit whose box cannot be computed names each component to measure, never the kit', () => {
    const recusas = enviar(
      { filhos: [kitAzul({ dimensoesKit: SEM_CAIXA }), VERDE_LIGADO] },
      { ...LIGADA, raiz: RAIZ_LIGADA },
    );
    expect(resumoKit(recusas)).toEqual([
      [R.kitSemCaixa, 'comp-a', { rotulo: 'COMP-A' }],
      [R.kitSemCaixa, 'comp-b', { rotulo: 'COMP-B' }],
    ]);
    // The stored box (99) never stands in for the computed one, and the line says to measure the
    // COMPONENT, never to fill in the kit's own sizes.
    expect(recusas[0]?.mensagem).toBe(
      'COMP-A: preencha a altura, a largura e a profundidade na aba Dimensões e peso. ' +
        'É componente de um kit, e a caixa do kit é calculada pelos componentes: ' +
        'nenhum deles tem as três medidas.',
    );
  });

  it('two kit variations sharing a component short of a box name it ONCE', () => {
    const kitVerde = filho(
      'verde',
      [verde],
      { componentesKit: RECEITA },
      { dimensoesKit: SEM_CAIXA },
    );
    const recusas = enviar({ filhos: [kitAzul({ dimensoesKit: SEM_CAIXA }), kitVerde] }, LIGADA);
    expect(recusas.map((r) => [r.codigo, r.produtoId])).toEqual([
      [R.kitSemCaixa, 'comp-a'],
      [R.kitSemCaixa, 'comp-b'],
    ]);
  });

  it("…and its line is kept under a new main product: the main product's never covers a kit", () => {
    const recusas = enviar({
      raiz: raiz(SEM_MEDIDAS),
      filhos: [kitAzul({ dimensoesKit: SEM_CAIXA }), VERDE],
    });
    expect(recusas.map((r) => [r.codigo, r.produtoId])).toEqual([
      [R.medidaFaltando, 'prod-pai'],
      [R.kitSemCaixa, 'comp-a'],
      [R.kitSemCaixa, 'comp-b'],
    ]);
  });

  it('a kit not computed reads NO measure (a new one is refused by its own name), never its stored', () => {
    const recusas = enviar({ filhos: [kitAzul(), VERDE] }, { ...NOVA, raiz: RAIZ_LIGADA });
    expect(resumoKit(recusas)).toEqual([
      [
        R.medidaFaltando,
        'prod-azul',
        { rotulo: 'CAMISA-azul', campos: ['peso', 'altura', 'largura', 'profundidade'] },
      ],
    ]);
  });

  it('⭐ a kit ALREADY in the store short of a box is refused too (owner decision 1), naming the components', () => {
    const ligado = kitAzul({ links: [link(1001, 1000)], dimensoesKit: SEM_CAIXA });
    expect(resumoKit(enviar({ filhos: [ligado, VERDE_LIGADO] }, LIGADA))).toEqual([
      [R.kitSemCaixa, 'comp-a', { rotulo: 'COMP-A' }],
      [R.kitSemCaixa, 'comp-b', { rotulo: 'COMP-B' }],
    ]);
    // Near-miss: the same kit in the store with its whole box computed passes.
    const inteiro = kitAzul({ links: [link(1001, 1000)], dimensoesKit: calculado() });
    expect(enviar({ filhos: [inteiro, VERDE_LIGADO] }, LIGADA)).toEqual([]);
  });

  it('a pause/resume-style member (`dimensoesKit: null`) judges no kit measure at all', () => {
    const ligado = kitAzul({ links: [link(1001, 1000)] });
    expect(enviar({ filhos: [ligado, VERDE_LIGADO] }, LIGADA)).toEqual([]);
  });

  it.each([
    ['a cycle', 'ciclo', ['prod-azul', 'kit-b', 'prod-azul']],
    ['a chain too deep', 'profundidade', ['prod-azul', 'k1', 'k2', 'k3', 'k4']],
    ['a component not read', 'naoCarregado', ['comp-a']],
  ] as const)(
    '%s ⇒ refused even in the store, naming each produto to fix once',
    (_caso, motivo, ids) => {
      const recusado = {
        efetivas: { origem: 'recusado' as const, motivo, ids: [...ids] },
        rotulos: { 'kit-b': 'KIT-B' },
      };
      const ligado = kitAzul({ links: [link(1001, 1000)], dimensoesKit: recusado });
      const recusas = enviar({ filhos: [ligado, VERDE_LIGADO] }, LIGADA);
      expect(recusas.map((r) => r.produtoId)).toEqual([...new Set(ids)]);
      expect(
        recusas.every((r) => r.codigo === R.kitNaoCalculavel && r.params.motivo === motivo),
      ).toBe(true);
      // Never "fill in … on the Dimensões e peso tab": the kit's own sizes are not the problem.
      expect(recusas.some((r) => r.mensagem.includes('Dimensões e peso'))).toBe(false);
      if (motivo === 'ciclo') {
        expect(recusas[1]?.params).toMatchObject({
          rotulo: 'KIT-B',
          cadeia: ['prod-azul', 'KIT-B', 'prod-azul'],
        });
      }
      if (motivo === 'naoCarregado') expect(recusas[0]?.params).toMatchObject({ cadeia: [] });
    },
  );

  it('near-miss: a kit with NO component is a normal produto, judged on its stored measures', () => {
    const vazio = filho('azul', [azul], { ehKit: true, componentesKit: {}, ...MEDIDAS });
    expect(enviar({ filhos: [vazio, VERDE] }, { ...NOVA, raiz: RAIZ_LIGADA })).toEqual([]);
    const semMedidas = filho('azul', [azul], { ehKit: true, componentesKit: {}, ...SEM_MEDIDAS });
    // Its measures come from the main product, as any variation's.
    expect(enviar({ filhos: [semMedidas, VERDE] }, { ...NOVA, raiz: RAIZ_LIGADA })).toEqual([]);
  });

  it('a main product that is a kit lends a variation its COMPUTED measures, never its stored', () => {
    const kitRaiz = raiz({ ehKit: true, componentesKit: RECEITA, ...SEM_MEDIDAS });
    const comCalculo = { ...kitRaiz, links: [link(1000)], dimensoesKit: calculado() };
    expect(enviar({ raiz: comCalculo, filhos: [AZUL, VERDE_LIGADO] }, LIGADA)).toEqual([]);
    // The near-miss: the same main product not computed lends nothing, though it stores a box.
    const semCalculo = {
      ...raiz({ ehKit: true, componentesKit: RECEITA }),
      links: [link(1000)],
    };
    expect(
      enviar({ raiz: semCalculo, filhos: [AZUL, VERDE_LIGADO] }, LIGADA).map((r) => r.produtoId),
    ).toEqual(['prod-azul']);
  });
});

describe('price: who and which table', () => {
  const PROMO = { ...CONTA, tabelaPromocionalId: 'tab-promo', tabelaPromocionalNome: 'Promoção' };
  const comPreco = { precos: { 'tab-varejo': { valor: 60 } } };
  const doisComPreco = [filho('azul', [azul], comPreco), filho('verde', [verde], comPreco)];
  const semPreco = (mudancas: Partial<EntradaEnviarLi>) =>
    enviar(mudancas).map((r) => [r.codigo, r.produtoId, r.params]);

  it('a main product that gives the price to its variations is named once', () => {
    expect(semPreco({ raiz: raiz({ precos: {} }), filhos: doisComPreco })).toEqual([
      [R.semPreco, 'prod-pai', { rotulo: 'CAMISA', tabela: 'Varejo', promocional: false }],
    ]);
  });

  it('a main product that does not: each variation answers for itself', () => {
    const propria = raiz({ propagatePriceToChildren: false });
    expect(semPreco({ raiz: propria, filhos: doisComPreco })).toEqual([]);
    expect(semPreco({ raiz: propria })).toEqual([
      [R.semPreco, 'prod-azul', { rotulo: 'CAMISA-azul', tabela: 'Varejo', promocional: false }],
      [R.semPreco, 'prod-verde', { rotulo: 'CAMISA-verde', tabela: 'Varejo', promocional: false }],
    ]);
  });

  it('a bad promotional price names that table; a missing one is no problem', () => {
    const com = (precos: Dados, conta: ContaDoPreflightLi = PROMO) =>
      semPreco({ conta, raiz: raiz({ precos }) });
    expect(com({ 'tab-varejo': { valor: 50 }, 'tab-promo': { valor: -1 } })).toEqual([
      [R.semPreco, 'prod-pai', { rotulo: 'CAMISA', tabela: 'Promoção', promocional: true }],
    ]);
    expect(
      com(
        { 'tab-varejo': { valor: 50 }, 'tab-promo': { valor: -1 } },
        { ...PROMO, tabelaPromocionalNome: null },
      ),
    ).toEqual([
      [R.semPreco, 'prod-pai', { rotulo: 'CAMISA', tabela: 'tab-promo', promocional: true }],
    ]);
    expect(com({ 'tab-varejo': { valor: 50 } })).toEqual([]);
    expect(com({ 'tab-varejo': { valor: -1 }, 'tab-promo': { valor: 40 } })).toEqual([
      [R.semPreco, 'prod-pai', { rotulo: 'CAMISA', tabela: 'Varejo', promocional: false }],
    ]);
  });

  it('without a price table there is one refusal, not one per price', () => {
    const conta = { ...CONTA, tabelaNormalId: '' };
    expect(codigos(enviar({ conta, raiz: raiz({ precos: {} }) }))).toEqual([R.semTabelaPreco]);
  });
});

describe('stock', () => {
  it('two kits that share one doubtful component name the component, once', () => {
    const peca = { estoquesAmbiguos: [{ produtoId: 'prod-peca', rotulo: 'PECA-1' }] };
    const recusas = enviar({
      filhos: [filho('azul', [azul], {}, peca), filho('verde', [verde], {}, peca)],
    });
    expect(recusas.map((r) => [r.codigo, r.produtoId, r.params])).toEqual([
      [R.estoqueAmbiguo, 'prod-peca', { rotulo: 'PECA-1' }],
    ]);
  });

  it('a kit with two doubtful components names both', () => {
    const estoquesAmbiguos = ['a', 'b'].map((n) => ({
      produtoId: `peca-${n}`,
      rotulo: `PECA-${n}`,
    }));
    const recusas = enviar({ filhos: [filho('azul', [azul], {}, { estoquesAmbiguos })] });
    expect(recusas.map((r) => r.produtoId)).toEqual(['peca-a', 'peca-b']);
  });
});

describe('options', () => {
  const tresCom = (uid: string) => ['a', 'b', 'c'].map((nome) => filho(nome, [uid]));

  it('one variante without an option, used by three variations, is said once', () => {
    const recusas = enviar({ filhos: tresCom(varianteFakePath('cor', 'roxo')) });
    expect(recusas.map((r) => [r.codigo, r.params])).toEqual([
      [R.varianteSemOpcao, { grupo: 'Cor', variante: 'Roxo', conta: 'Loja Teste' }],
    ]);
  });

  it('a grupo in conflict, used by three variations, is said once', () => {
    const recusas = enviar({
      grupos: [corComAzulEmDuasOpcoes('conta-1'), TAMANHO],
      filhos: tresCom(azul),
    });
    expect(codigos(recusas)).toEqual([R.vinculosEmConflito]);
  });

  it('a conflict in an option this product does not use is not its problem', () => {
    const grupos = [corComAzulEmDuasOpcoes('conta-1'), TAMANHO];
    expect(enviar({ grupos, filhos: [VERDE] })).toEqual([]);
    // Nor is one that only its linked variations use.
    expect(enviar({ grupos, filhos: [AZUL_LIGADO, VERDE] }, LIGADA)).toEqual([]);
  });

  it('one grade linked in two grupos names both, also the one this product does not use', () => {
    const outraCor = (conta: string): GrupoDoPreflightLi => ({
      ...COR,
      id: 'cor-antiga',
      nome: 'Cor antiga',
      linksVariacoesli: [entradaDeGrade(conta, 10, [[102, 'verde']])],
    });
    const com = (conta: string, ...filhos: MembroDoPreflightLi[]) =>
      enviar({ grupos: [COR, outraCor(conta)], filhos }).filter(
        (r) => r.codigo === R.vinculosEmConflito,
      );
    const uma = [{ grupos: ['Cor', 'Cor antiga'], conta: 'Loja Teste' }];
    expect(com('conta-1', VERDE).map((r) => r.params)).toEqual(uma);
    const daOutra = filho('outra', [varianteFakePath('cor-antiga', 'verde')]);
    expect(com('conta-1', VERDE, daOutra).map((r) => r.params)).toEqual(uma);
    expect(com('conta-2', VERDE)).toEqual([]);
  });

  it('a lost option and two without a link in one variation are all told', () => {
    const cor = {
      ...COR,
      variantesIds: [...COR.variantesIds, 'rosa'],
      nomesDasVariantes: { roxo: 'Roxo', rosa: 'Rosa' },
    };
    const uids = ['bege', 'roxo', 'rosa'].map((v) => varianteFakePath('cor', v));
    const recusas = enviar({ grupos: [cor, TAMANHO], filhos: [AZUL, filho('mista', uids)] });
    expect(recusas.map((r) => [r.codigo, r.params])).toEqual([
      [R.varianteInexistente, { rotulo: 'CAMISA-mista' }],
      [R.varianteSemOpcao, { grupo: 'Cor', variante: 'Roxo', conta: 'Loja Teste' }],
      [R.varianteSemOpcao, { grupo: 'Cor', variante: 'Rosa', conta: 'Loja Teste' }],
    ]);
  });

  it('something that is no text in the list is an option lost, never one option less', () => {
    const recusas = enviar({ filhos: [AZUL, filho('verde', [verde, 7])] });
    expect(recusas.map((r) => [r.codigo, r.produtoId])).toEqual([
      [R.varianteInexistente, 'prod-verde'],
    ]);
  });

  it('two new variations with the same options: the second is refused', () => {
    const recusas = enviar({ filhos: [AZUL, filho('anil', [azul])] });
    expect(recusas.map((r) => [r.codigo, r.produtoId, r.params])).toEqual([
      [R.opcoesRepetidas, 'prod-anil', { rotulo1: 'CAMISA-azul', rotulo2: 'CAMISA-anil' }],
    ]);
  });

  it('a variation with two links is not compared as a new one', () => {
    const comDois = { ...AZUL_LIGADO, links: [link(1001, 1000), link(1003, 1000)] };
    const anil = filho('anil', [azul], {}, { links: [link(1004, 1000)] });
    expect(codigos(enviar({ filhos: [comDois, anil] }, LIGADA))).toEqual([R.doisVinculos]);
  });

  it('the same options as another one, and other grupos than the one in the store', () => {
    const gemeas = ['a', 'b'].map((nome) => filho(nome, [azul, tamanhoP]));
    const recusas = enviar({ filhos: [VERDE_LIGADO, ...gemeas] }, LIGADA);
    expect(recusas.map((r) => [r.codigo, r.produtoId])).toEqual([
      [R.opcoesRepetidas, 'prod-b'],
      [R.gruposDiferentes, 'prod-a'],
      [R.gruposDiferentes, 'prod-b'],
    ]);
  });

  it('the variation that has other grupos than most is the one refused, first or last', () => {
    const quem = (filhos: readonly MembroDoPreflightLi[], base = NOVA) =>
      enviar({ filhos }, base).map((r) => [r.codigo, r.produtoId]);
    const diferente = filho('azul-p', [azul, tamanhoP]);
    const ROXO = filho('roxo', [varianteFakePath('cor', 'roxo')]);
    const grupos = [
      {
        ...COR,
        linksVariacoesli: [
          entradaDeGrade('conta-1', 10, [
            [101, 'azul'],
            [102, 'verde'],
            [103, 'roxo'],
          ]),
        ],
      },
      TAMANHO,
    ];
    const so = [[R.gruposDiferentes, 'prod-azul-p']];
    const base = { ...NOVA, grupos };
    expect(quem([diferente, VERDE, ROXO], base)).toEqual(so);
    expect(quem([VERDE, ROXO, diferente], base)).toEqual(so);
    // Two against two: the first kind stays.
    const outra = filho('verde-p', [verde, tamanhoP]);
    expect(quem([AZUL, VERDE, diferente, outra])).toEqual([
      [R.gruposDiferentes, 'prod-azul-p'],
      [R.gruposDiferentes, 'prod-verde-p'],
    ]);
    // An odd one in the store does not get a good new one refused.
    const raraLigada = { ...diferente, links: [link(1005, 1000)] };
    expect(quem([raraLigada, AZUL_LIGADO, VERDE_LIGADO, ROXO], { ...LIGADA, grupos })).toEqual([]);
  });

  it('as many grupos, but other ones, are different grupos', () => {
    const lona = varianteFakePath('material', 'lona');
    const material: GrupoDoPreflightLi = {
      id: 'material',
      nome: 'Material',
      variantesIds: ['lona'],
      nomesDasVariantes: {},
      linksVariacoesli: [entradaDeGrade('conta-1', 50, [[501, 'lona']])],
    };
    const com = (...filhos: MembroDoPreflightLi[]) =>
      enviar({ grupos: [...GRUPOS, material], filhos }).map((r) => [r.codigo, r.produtoId]);
    expect(com(AZUL, filho('so-p', [tamanhoP]))).toEqual([[R.gruposDiferentes, 'prod-so-p']]);
    expect(com(filho('azul-p', [azul, tamanhoP]), filho('lona-p', [lona, tamanhoP]))).toEqual([
      [R.gruposDiferentes, 'prod-lona-p'],
    ]);
  });

  it('the grupos of a linked variation win, wherever it is in the list', () => {
    const azulP = filho('azul-p', [azul, tamanhoP]);
    const verdeLigado = [azulP, VERDE_LIGADO];
    expect(enviar({ filhos: verdeLigado }, LIGADA).map((r) => [r.codigo, r.produtoId])).toEqual([
      [R.gruposDiferentes, 'prod-azul-p'],
    ]);
  });

  it('two options of one grade in the same variation are refused', () => {
    const duas = filho('azul-verde', [azul, verde]);
    expect(enviar({ filhos: [duas, VERDE] }).map((r) => [r.codigo, r.produtoId])).toEqual([
      [R.gruposDiferentes, 'prod-azul-verde'],
    ]);
    expect(codigos(enviar({ filhos: [duas] }))).toEqual([R.gruposDiferentes]);
  });
});

describe('links of the family', () => {
  it('a main product linked to a variation of the store: only it is named', () => {
    const recusas = enviar({ raiz: raiz({}, { links: [link(1000, 77)] }) }, LIGADA);
    expect(resumo(recusas)).toEqual([
      [
        'familia-quebrada',
        'prod-pai',
        `O produto principal CAMISA está vinculado a uma variação da loja. ${VINCULE_TUDO}`,
      ],
    ]);
  });

  it('a main product with two links, or one that does not read: only it is named', () => {
    const com = (links: readonly unknown[]) =>
      resumo(enviar({ raiz: raiz({}, { links }) }, LIGADA));
    expect(com([link(1000), link(2000)])).toEqual([
      [
        'dois-vinculos',
        'prod-pai',
        'CAMISA tem mais de um vínculo com a loja Loja Teste (produtos 1000 e 2000). ' +
          VINCULE_TUDO,
      ],
    ]);
    expect(com([link('1000')])).toEqual([
      [
        'vinculo-ilegivel',
        'prod-pai',
        `O vínculo de CAMISA com a loja Loja Teste não é válido. ${VINCULE_TUDO}`,
      ],
    ]);
  });

  it('when no linked variation matches the main product, one line speaks for all', () => {
    const uma = [
      [
        'familia-quebrada',
        'prod-pai',
        `Os vínculos das variações não combinam com o do produto principal. ${VINCULE_TUDO}`,
      ],
    ];
    // A main product that is not linked.
    expect(resumo(enviar({ filhos: [AZUL_LIGADO, VERDE] }))).toEqual(uma);
    expect(resumo(enviar({ filhos: [AZUL_LIGADO, VERDE_LIGADO] }))).toEqual(uma);
    // One that is linked to another product of the store.
    const deOutro = raiz({}, { links: [link(9000)] });
    expect(resumo(enviar({ raiz: deOutro }, LIGADA))).toEqual(uma);
  });

  it('a wrong link hides neither the other owner nor the name', () => {
    const azulRuim = {
      ...AZUL_LIGADO,
      links: [link(1001, 1009)],
      outroDono: { id: 'prod-x', nome: 'Boné' },
      dados: filho('azul', [azul], { nome: '' }).dados,
    };
    const recusas = enviar({ filhos: [azulRuim, VERDE_LIGADO] }, LIGADA);
    expect(codigos(recusas)).toEqual([R.nomeVazio, R.familiaQuebrada, R.idDeOutroProduto]);
  });

  it('a linked variation that names no parent, two, or one that does not read', () => {
    const com = (links: readonly unknown[]) =>
      codigos(enviar({ filhos: [{ ...AZUL_LIGADO, links }] }, LIGADA));
    expect(com([link(1001)])).toEqual([R.familiaQuebrada]);
    expect(com([link(1001, 1000), link(1001, 2000)])).toEqual([R.familiaQuebrada]);
    expect(com([link(1001, 'x')])).toEqual([R.familiaQuebrada]);
  });

  it('the other owner without a name goes by its id', () => {
    const recusas = enviar(
      { raiz: { ...RAIZ_LIGADA, outroDono: { id: 'prod-x', nome: null } } },
      LIGADA,
    );
    expect(recusas.map((r) => [r.codigo, r.params])).toEqual([
      [R.idDeOutroProduto, { rotulo: 'CAMISA', id: 1000, nome: 'prod-x' }],
    ]);
  });
});

describe('flows', () => {
  const fechados = { preco: false, estoque: false };

  it('one new variation is enough, and one line names it and every closed flow', () => {
    const recusas = enviar({ filhos: [AZUL_LIGADO, VERDE], fluxosAbertos: fechados }, LIGADA);
    expect(recusas.map((r) => [r.codigo, r.params])).toEqual([
      [R.fluxoFechado, { fluxos: ['preco', 'estoque'], novas: ['CAMISA-verde'] }],
    ]);
  });

  it('a new product is named as a whole', () => {
    const recusas = enviar({ fluxosAbertos: { preco: true, estoque: false } });
    expect(recusas.map((r) => r.params)).toEqual([{ fluxos: ['estoque'], novas: [] }]);
  });

  it('a test run skips only them', () => {
    const recusas = enviar({ fluxosAbertos: fechados, simulacao: true, ficha: FICHA_VAZIA });
    expect(codigos(recusas)).toEqual([R.semCategoria, R.semMarca]);
  });
});

describe('what only a new product, or a new variation, needs', () => {
  it('a new variation of a linked product needs the price table and the depósito of the conta', () => {
    const conta = { ...CONTA, tabelaNormalId: null, temDeposito: false };
    expect(codigos(enviar({ conta, filhos: [AZUL_LIGADO, VERDE] }, LIGADA))).toEqual([
      R.semTabelaPreco,
      R.semDeposito,
    ]);
  });

  it('but not the size chart, and a main product with a bad link needs no card', () => {
    const tabela = { tipo: 'nao-encontrada' } as const;
    expect(enviar({ tabela, filhos: [AZUL_LIGADO, VERDE] }, LIGADA)).toEqual([]);
    const doisLinks = raiz({}, { links: [link(1000), link(2000)] });
    expect(codigos(enviar({ raiz: doisLinks, ficha: FICHA_VAZIA }, LIGADA))).toEqual([
      R.doisVinculos,
    ]);
  });

  it('the SKU rules and the limit of 50 look at the variations of the store too', () => {
    const com = (sku: string) =>
      codigos(
        enviar(
          {
            filhos: [{ ...AZUL_LIGADO, dados: filho('azul', [azul], { sku }).dados }, VERDE_LIGADO],
          },
          LIGADA,
        ),
      );
    expect(com('SKU-A ')).toEqual([R.skuInvalido]);
    expect(com('CAMISA-verde')).toEqual([R.skuRepetido]);

    const { filhos = [], grupos } = familiaDe(51);
    const umaNova = filhos.map((f, i) => (i === 0 ? f : { ...f, links: [link(2000 + i, 1000)] }));
    expect(codigos(enviar({ grupos, filhos: umaNova }, LIGADA))).toEqual([R.variacoesDemais]);
  });
});

describe('what has no name goes by its id', () => {
  it.each([null, ' '])('a conta named %j', (nome) => {
    const conta = { ...CONTA, nome, temDeposito: false };
    expect(enviar({ conta })[0]?.mensagem).toContain('A conta conta-1 não tem depósito.');
    const doisLinks = raiz({}, { links: [link(1000), link(2000)] });
    expect(enviar({ conta, raiz: doisLinks }, LIGADA)[0]?.mensagem).toContain(
      'com a loja conta-1 (',
    );
  });

  it('a grupo and a variante', () => {
    const cor = { ...COR, nome: '', variantesIds: ['azul', 'constructor'], nomesDasVariantes: {} };
    const semNome = filho('rara', [varianteFakePath('cor', 'constructor')]);
    expect(enviar({ grupos: [cor], filhos: [AZUL, semNome] }).map((r) => r.params)).toEqual([
      { grupo: 'cor', variante: 'constructor', conta: 'Loja Teste' },
    ]);
  });
});

describe('rotuloDoProdutoErpLi', () => {
  it.each([
    ['the SKU', { sku: 'SKU-A', nome: 'Produto A' }, 'SKU-A'],
    ['a blank SKU ⇒ the name', { sku: ' ', nome: 'Produto A' }, 'Produto A'],
    ['no SKU ⇒ the name', { nome: 'Produto A' }, 'Produto A'],
    ['a SKU that is no text ⇒ the name', { sku: 1001, nome: 'Produto A' }, 'Produto A'],
    ['both blank ⇒ the id', { sku: '', nome: ' ' }, 'prod-pai'],
    ['nothing ⇒ the id', {}, 'prod-pai'],
  ])('%s', (_caso, dados, esperado) => {
    expect(rotuloDoProdutoErpLi({ id: 'prod-pai', dados })).toBe(esperado);
  });
});

describe('the size of the description', () => {
  const grande = 'a'.repeat(MAX_BYTES_DESCRICAO_LI + 1);

  it('the text of the card counts, and it wins over the text of the ERP', () => {
    const com = (descricao: string, descricaoErp: string) =>
      codigos(enviar({ ficha: { ...FICHA_VAZIA, descricao }, descricaoErp }, LIGADA));
    expect(com(grande, 'x')).toEqual([R.descricaoGrande]);
    expect(com('x', grande)).toEqual([]);
  });

  it('the size chart counts; alone, only on a first send', () => {
    const tabela = { tipo: 'tabela', texto: grande } as const;
    expect(codigos(enviar({ tabela }, LIGADA))).toEqual([R.descricaoGrande]);
    expect(codigos(enviar({ tabela, descricaoErp: null }))).toEqual([R.descricaoGrande]);
    expect(enviar({ tabela, descricaoErp: null }, LIGADA)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                              Pause and resume                               */
/* -------------------------------------------------------------------------- */

describe('preflightStatusLi', () => {
  const semNada = raiz(
    { nome: '', sku: '', precos: null, ...SEM_MEDIDAS },
    { links: [link(1000)] },
  );
  const contaPelada = { ...CONTA, tabelaNormalId: null, temDeposito: false };

  it.each([ACAO_ANUNCIO_LI.pausar, ACAO_ANUNCIO_LI.reativar])(
    '%s: no price, stock, measure, name or SKU ever blocks it',
    (acao) => {
      expect(status({ acao, raiz: semNada, conta: contaPelada, credencial: 'nao-lida' })).toEqual(
        [],
      );
    },
  );

  it('a product not linked, with an empty conta, gets that one refusal', () => {
    expect(codigos(status({ raiz: raiz({ sku: '' }), conta: contaPelada }))).toEqual([
      R.naoVinculado,
    ]);
  });

  it('a main product with two links gets its own way out', () => {
    expect(resumo(status({ raiz: raiz({}, { links: [link(2000), link(1000)] }) }))).toEqual([
      [
        'dois-vinculos',
        'prod-pai',
        'CAMISA tem mais de um vínculo com a loja Loja Teste (produtos 1000 e 2000). ' +
          VINCULE_TUDO,
      ],
    ]);
  });

  it('an invalid credential stops a pause', () => {
    expect(codigos(status({ credencial: 'invalida' }))).toEqual([R.credencial]);
  });

  it('a resume needs a linked product too', () => {
    expect(codigos(status({ acao: ACAO_ANUNCIO_LI.reativar, raiz: raiz() }))).toEqual([
      R.naoVinculado,
    ]);
  });

  it('a running job excuses the missing link, never a bad one', () => {
    const doisLinks = raiz({}, { links: [link(1000), link(2000)] });
    expect(codigos(status({ emAndamento: true, raiz: doisLinks }))).toEqual([R.doisVinculos]);
  });

  it('a product in the trash of the store is still linked', () => {
    const naLixeira = raiz({}, { links: [link(1000, null, { removido: true })] });
    expect(status({ raiz: naLixeira })).toEqual([]);
  });

  it('the other link problems of the main product', () => {
    const com = (links: readonly unknown[]) => codigos(status({ raiz: raiz({}, { links }) }));
    expect(com([link('1000')])).toEqual([R.vinculoIlegivel]);
    expect(com([link(1000, 77)])).toEqual([R.familiaQuebrada]);
    const doOutro = { ...RAIZ_LIGADA, outroDono: { id: 'prod-x', nome: 'Boné' } };
    expect(codigos(status({ raiz: doOutro }))).toEqual([R.idDeOutroProduto]);
  });

  it('the first four hide the rest', () => {
    const recusas = status({
      acao: ACAO_ANUNCIO_LI.reativar,
      conta: null,
      raiz: raiz({ paiId: 'outro-pai' }),
      primeiraPorTerminar: true,
    });
    expect(codigos(recusas)).toEqual([R.contaInativa, R.naoERaiz]);
  });
});

/* -------------------------------------------------------------------------- */
/*                                One member again                             */
/* -------------------------------------------------------------------------- */

describe('recusasDoMembroAnuncioLi', () => {
  const julgar = (m: MembroDoPreflightLi, resto: { raiz?: MembroDoPreflightLi } = {}) =>
    recusasDoMembroAnuncioLi({
      conta: CONTA,
      raiz: RAIZ_LIGADA,
      grupos: [COR],
      membro: m,
      ...resto,
    });

  it('a good new variation passes with only its own grupo', () => {
    expect(julgar(VERDE)).toEqual([]);
  });

  it('a linked one passes with no grupo at all', () => {
    const e = { conta: CONTA, raiz: RAIZ_LIGADA, membro: VERDE_LIGADO, grupos: [] };
    expect(recusasDoMembroAnuncioLi(e)).toEqual([]);
    // The near-miss: a new one needs them.
    expect(codigos(recusasDoMembroAnuncioLi({ ...e, membro: VERDE }))).toEqual([
      R.varianteInexistente,
    ]);
  });

  it('a conflict in the links of a variation that is in the store is not looked at', () => {
    const grupos = [corComAzulEmDuasOpcoes('conta-1')];
    const e = { conta: CONTA, raiz: RAIZ_LIGADA, membro: AZUL_LIGADO, grupos };
    expect(recusasDoMembroAnuncioLi(e)).toEqual([]);
    expect(codigos(recusasDoMembroAnuncioLi({ ...e, membro: AZUL }))).toEqual([
      R.vinculosEmConflito,
    ]);
  });

  it('the main product is judged on its own measures', () => {
    expect(julgar(raiz(), { raiz: raiz() })).toEqual([]);
    const semPeso = raiz({ pesoBrutoKg: null });
    expect(codigos(julgar(semPeso, { raiz: semPeso }))).toEqual([R.medidaFaltando]);
  });

  it('what changed since the click comes back, in order', () => {
    const recusas = recusasDoMembroAnuncioLi({
      conta: CONTA,
      raiz: raiz({ ...SEM_MEDIDAS, precos: {} }, { links: [link(1000)] }),
      membro: filho('azul', [azul], { nome: '' }),
      grupos: [corComAzulEmDuasOpcoes('conta-1')],
    });
    expect(codigos(recusas)).toEqual([
      R.nomeVazio,
      R.medidaFaltando,
      R.vinculosEmConflito,
      R.semPreco,
    ]);
  });
});

it('raw documents never throw', () => {
  const lixo = { nome: 7, sku: {}, variacoesUid: 5, grupoDeVariacoesUid: 'x', precos: 'x' };
  const estranho = membro('prod-x', lixo, { links: [null, 3, 'x', []] });
  const e = { ...NOVA, raiz: membro('prod-y', lixo), filhos: [estranho, estranho] };
  expect(codigos(preflightEnviarLi(e).recusas)).toContain(R.varianteInexistente);
});
