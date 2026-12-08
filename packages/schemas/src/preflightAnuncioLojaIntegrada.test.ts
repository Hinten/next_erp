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
  varianteFakePath,
  type CodigoRecusaAnuncioLi,
  type ContaDoPreflightLi,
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
  ...resto,
});

const raiz = (dados: Dados = {}, resto: Partial<MembroDoPreflightLi> = {}) =>
  membro(
    'prod-pai',
    {
      paiId: null,
      nome: 'Camisa',
      sku: 'CAMISA',
      precos: { t1: { valor: 50 } },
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
  tabelaNormalId: 't1',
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
      'Crie ao menos uma na aba Variações do produto (por exemplo, "Único").',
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
  'sem-opcoes': {
    recusado: enviar({ filhos: [AZUL, filho('verde', [])] }),
    produtoId: 'prod-verde',
    texto:
      'A variação CAMISA-verde não tem opções escolhidas (cor, tamanho...). ' +
      'Escolha as opções na aba Variações do produto principal.',
    vizinho: enviar({ filhos: [AZUL, filho('verde', [verde])] }),
  },
  'variante-inexistente': {
    recusado: enviar({ filhos: [AZUL, filho('verde', [varianteFakePath('cor', 'bege')])] }),
    produtoId: 'prod-verde',
    texto:
      'A variação CAMISA-verde usa uma opção que não existe mais no ERP. ' +
      'Escolha as opções de novo na aba Variações do produto principal.',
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
      'Confira as opções das duas no produto e os vínculos em Inventário › Variações.',
    vizinho: enviar({ filhos: [filho('anil', [verde]), AZUL_LIGADO] }, LIGADA),
  },
  'grupos-diferentes': {
    recusado: enviar({ filhos: [filho('azul-p', [azul, tamanhoP]), VERDE] }),
    produtoId: 'prod-verde',
    texto:
      'Todas as variações precisam usar os mesmos grupos na loja, com uma opção de cada. ' +
      'CAMISA-verde está diferente. ' +
      'Confira as opções dela no produto e os vínculos em Inventário › Variações.',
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
    recusado: enviar({ raiz: raiz({ precos: { t1: { valor: 0 } } }) }),
    produtoId: 'prod-pai',
    texto: 'Falta um preço válido de CAMISA na tabela Varejo. Preencha na aba Preço e custo.',
    vizinho: enviar({ raiz: raiz({ precos: { t1: { valor: 0.01 } } }) }),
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
          { estoquesAmbiguos: [{ produtoId: 'prod-azul', rotulo: 'S-1' }] },
        ),
        VERDE,
      ],
    }),
    produtoId: 'prod-azul',
    texto:
      'S-1 tem dois registros de estoque no mesmo depósito. ' +
      'Deixe um só registro nesse depósito e envie de novo.',
    vizinho: enviar(
      {
        filhos: [
          { ...AZUL_LIGADO, estoquesAmbiguos: [{ produtoId: 'prod-azul', rotulo: 'S-1' }] },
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
    texto: `CAMISA-azul tem dois vínculos com a loja Loja Teste (produtos 1001 e 1003). ${VINCULE}`,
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
    recusado: enviar({ filhos: [{ ...AZUL_LIGADO, links: [link(1001, 1009)] }] }, LIGADA),
    produtoId: 'prod-azul',
    texto: `O vínculo de CAMISA-azul não combina com o do produto principal. ${VINCULE_TUDO}`,
    vizinho: enviar({ filhos: [{ ...AZUL_LIGADO, links: [link(1001, '1000')] }] }, LIGADA),
  },
  'id-de-outro-produto': {
    recusado: enviar(
      { filhos: [{ ...AZUL_LIGADO, outroDono: { id: 'prod-x', nome: 'Boné' } }, VERDE_LIGADO] },
      LIGADA,
    ),
    produtoId: 'prod-azul',
    texto:
      'O produto 1001 da loja já está vinculado a outro produto do ERP: Boné. ' +
      'Desvincule um dos dois.',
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

  it('a kit family', () => {
    const kit = { ehKit: true, componentesKit: { 'prod-peca': { quantidade: 2 } } };
    expect(
      tipos({
        ...NOVA,
        raiz: raiz(kit),
        filhos: [filho('azul', [azul], kit), filho('verde', [verde], kit)],
      }),
    ).toHaveLength(3);
  });

  it('migrated data: odd shapes that are still right', () => {
    const migrada: EntradaEnviarLi = {
      ...LIGADA,
      raiz: raiz(
        { paiId: '', filhoUnicoId: null, precos: { t1: 50 } },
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
        filho('roxo', [varianteFakePath('cor', 'roxo')], { precos: { t1: { valor: 60 } } }),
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

describe('price: who and which table', () => {
  const PROMO = { ...CONTA, tabelaPromocionalId: 't2', tabelaPromocionalNome: 'Promoção' };
  const comPreco = { precos: { t1: { valor: 60 } } };
  const doisComPreco = [filho('azul', [azul], comPreco), filho('verde', [verde], comPreco)];
  const semPreco = (mudancas: Partial<EntradaEnviarLi>) =>
    enviar(mudancas).map((r) => [r.codigo, r.produtoId, r.params]);

  it('a main product that gives the price to its variations is named once', () => {
    expect(semPreco({ raiz: raiz({ precos: {} }), filhos: doisComPreco })).toEqual([
      [R.semPreco, 'prod-pai', { rotulo: 'CAMISA', tabela: 'Varejo' }],
    ]);
  });

  it('a main product that does not: each variation answers for itself', () => {
    const propria = raiz({ propagatePriceToChildren: false });
    expect(semPreco({ raiz: propria, filhos: doisComPreco })).toEqual([]);
    expect(semPreco({ raiz: propria })).toEqual([
      [R.semPreco, 'prod-azul', { rotulo: 'CAMISA-azul', tabela: 'Varejo' }],
      [R.semPreco, 'prod-verde', { rotulo: 'CAMISA-verde', tabela: 'Varejo' }],
    ]);
  });

  it('a bad promotional price names that table; a missing one is no problem', () => {
    const com = (precos: Dados, conta: ContaDoPreflightLi = PROMO) =>
      semPreco({ conta, raiz: raiz({ precos }) });
    expect(com({ t1: { valor: 50 }, t2: { valor: -1 } })).toEqual([
      [R.semPreco, 'prod-pai', { rotulo: 'CAMISA', tabela: 'Promoção' }],
    ]);
    expect(
      com({ t1: { valor: 50 }, t2: { valor: -1 } }, { ...PROMO, tabelaPromocionalNome: null }),
    ).toEqual([[R.semPreco, 'prod-pai', { rotulo: 'CAMISA', tabela: 't2' }]]);
    expect(com({ t1: { valor: 50 } })).toEqual([]);
    expect(com({ t1: { valor: -1 }, t2: { valor: 40 } })).toEqual([
      [R.semPreco, 'prod-pai', { rotulo: 'CAMISA', tabela: 'Varejo' }],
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

  it('one grade linked in two grupos is seen here, with every grupo in hand', () => {
    const outraCor: GrupoDoPreflightLi = { ...COR, id: 'cor-antiga', nome: 'Cor antiga' };
    const recusas = enviar({ grupos: [COR, outraCor], filhos: [VERDE] });
    expect(recusas.map((r) => [r.codigo, r.params])).toEqual([
      [R.vinculosEmConflito, { grupo: 'Cor', conta: 'Loja Teste' }],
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
        'CAMISA tem dois vínculos com a loja Loja Teste (produtos 1000 e 2000). ' + VINCULE_TUDO,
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

  it('a linked variation under a main product that is not linked', () => {
    expect(enviar({ filhos: [AZUL_LIGADO, VERDE] }).map((r) => [r.codigo, r.produtoId])).toEqual([
      [R.familiaQuebrada, 'prod-azul'],
    ]);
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
      [R.idDeOutroProduto, { id: 1000, nome: 'prod-x' }],
    ]);
  });
});

describe('flows', () => {
  const fechados = { preco: false, estoque: false };

  it('each closed one is said, and one new variation is enough', () => {
    const recusas = enviar({ filhos: [AZUL_LIGADO, VERDE], fluxosAbertos: fechados }, LIGADA);
    expect(recusas.map((r) => r.params)).toEqual([{ fluxo: 'preco' }, { fluxo: 'estoque' }]);
  });

  it('a test run skips only them', () => {
    const recusas = enviar({ fluxosAbertos: fechados, simulacao: true, ficha: FICHA_VAZIA });
    expect(codigos(recusas)).toEqual([R.semCategoria, R.semMarca]);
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
        'CAMISA tem dois vínculos com a loja Loja Teste (produtos 1000 e 2000). ' + VINCULE_TUDO,
      ],
    ]);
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
