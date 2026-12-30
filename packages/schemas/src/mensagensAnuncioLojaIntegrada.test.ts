import { describe, expect, it } from 'vitest';
import { ACAO_ANUNCIO_LI, type AcaoAnuncioLi } from './anuncioLojaIntegrada';
import { CAMPO_PRODUTO_LI } from './comparacaoProdutoLojaIntegrada';
import {
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  MENSAGEM_INICIO_ANUNCIO_LI,
  MOTIVO_NAO_CHEGOU_LI,
  ROTULO_CAMPO_PRODUTO_LI,
  avisoAnuncioDeStatusLi,
  codigoAnuncioLiSchema,
  codigoNotaAnuncioLiSchema,
  codigoRecusaAnuncioLiSchema,
  mensagemAnuncioLi,
  mensagemDoFimAnuncioLi,
  mensagemNotaAnuncioLi,
  mensagemRecusaAnuncioLi,
  motivoNaoChegouLi,
  motivoNaoChegouLiSchema,
  nomeDaFotoLi,
  paramsNaoChegouLi,
  type CodigoAnuncioLi,
  type CodigoNotaAnuncioLi,
  type CodigoRecusaAnuncioLi,
  type MotivoNaoChegouLi,
  type ParamsAnuncioLi,
  type ParamsNotaAnuncioLi,
  type ParamsRecusaAnuncioLi,
} from './mensagensAnuncioLojaIntegrada';

/** Every text is written out: these sentences are what the operator reads. */

type Caso<C> = readonly [codigo: C, texto: string, esperado: string];
const recusa = <C extends CodigoRecusaAnuncioLi>(
  codigo: C,
  params: ParamsRecusaAnuncioLi[C],
  esperado: string,
): Caso<CodigoRecusaAnuncioLi> => [codigo, mensagemRecusaAnuncioLi(codigo, params), esperado];
const codigo = <C extends CodigoAnuncioLi>(
  c: C,
  params: ParamsAnuncioLi[C],
  esperado: string,
): Caso<CodigoAnuncioLi> => [c, mensagemAnuncioLi(c, params), esperado];
const nota = <C extends CodigoNotaAnuncioLi>(
  c: C,
  params: ParamsNotaAnuncioLi[C],
  esperado: string,
): Caso<CodigoNotaAnuncioLi> => [c, mensagemNotaAnuncioLi(c, params), esperado];

const R = CODIGO_RECUSA_ANUNCIO_LI;
const RECUSAS = [
  recusa(
    R.contaInativa,
    {},
    'A conta da Loja Integrada não existe ou está inativa. Confira em Canais de venda › Loja Integrada.',
  ),
  recusa(
    R.credencial,
    { conta: 'Loja 1' },
    'A conta Loja 1 está sem credencial válida. Abra a conta em Canais de venda › Loja Integrada e confira a credencial.',
  ),
  recusa(
    R.produtoAusente,
    {},
    'Produto não encontrado. Ele pode ter sido excluído: atualize a página.',
  ),
  recusa(R.naoERaiz, {}, 'Esta é uma variação. Abra o produto principal e faça isso por lá.'),
  recusa(
    R.semVariacoes,
    {},
    'Só é possível enviar à Loja Integrada produtos com variações. Na aba Variações do produto, escolha um grupo e uma opção (por exemplo, Tamanho › Único) e clique em "Gerar variações".',
  ),
  recusa(
    R.variacoesDemais,
    { n: 51 },
    'Este produto tem 51 variações. A Loja Integrada aceita no máximo 50. Separe as variações em mais de um produto.',
  ),
  recusa(R.nomeVazio, { rotulo: 'SKU-A' }, 'SKU-A: preencha o nome.'),
  recusa(R.skuVazio, { rotulo: 'Camisa azul' }, 'Camisa azul: preencha o SKU.'),
  recusa(
    R.skuInvalido,
    { sku: 'SKU-A ' },
    'O SKU "SKU-A " não é aceito: use até 255 caracteres, sem espaço no início ou no fim.',
  ),
  recusa(
    R.skuRepetido,
    { sku: 'SKU-A' },
    'O SKU SKU-A está repetido neste produto. Cada variação e o produto principal precisam de um SKU próprio.',
  ),
  recusa(
    R.medidaFaltando,
    { rotulo: 'SKU-A', campos: ['altura'] },
    'SKU-A: preencha a altura na aba Dimensões e peso.',
  ),
  recusa(
    R.medidaFaltando,
    { rotulo: 'SKU-A', campos: ['peso', 'altura', 'largura', 'profundidade'] },
    'SKU-A: preencha o peso bruto, a altura, a largura e a profundidade na aba Dimensões e peso.',
  ),
  recusa(
    R.kitSemCaixa,
    { rotulo: 'COMP-A' },
    'COMP-A: preencha a altura, a largura e a profundidade na aba Dimensões e peso. É componente de um kit, e a caixa do kit é calculada pelos componentes: nenhum deles tem as três medidas.',
  ),
  recusa(
    R.kitNaoCalculavel,
    { rotulo: 'KIT-B', motivo: 'ciclo', cadeia: ['KIT-A', 'KIT-B', 'KIT-A'] },
    'KIT-B está num ciclo de kits (KIT-A › KIT-B › KIT-A): um kit não pode conter a si mesmo, e o peso e a caixa não podem ser calculados. Tire o componente que fecha o ciclo, na aba Kit.',
  ),
  recusa(
    R.kitNaoCalculavel,
    { rotulo: 'K5', motivo: 'profundidade', cadeia: ['K1', 'K2', 'K3', 'K4', 'K5'] },
    'K5 está numa cadeia de kits dentro de kits com mais de 4 níveis (K1 › K2 › K3 › K4 › K5), e o peso e a caixa não podem ser calculados. Use componentes que não sejam kits, na aba Kit.',
  ),
  recusa(
    R.kitNaoCalculavel,
    { rotulo: 'COMP-A', motivo: 'naoCarregado', cadeia: [] },
    'COMP-A não pôde ser lido para calcular o peso e a caixa do kit. Envie de novo; se continuar, confira os componentes do kit na aba Kit.',
  ),
  recusa(
    R.semOpcoes,
    { rotulo: 'SKU-A' },
    'A variação SKU-A não tem opções escolhidas (cor, tamanho...). Abra essa variação e escolha as opções na aba Variações dela.',
  ),
  recusa(
    R.varianteInexistente,
    { rotulo: 'SKU-A' },
    'A variação SKU-A usa uma opção que não existe mais no ERP. Abra essa variação e escolha as opções de novo na aba Variações dela.',
  ),
  recusa(
    R.varianteSemOpcao,
    { grupo: 'Cor', variante: 'Azul', conta: 'Loja 1' },
    'Vincule Cor › Azul a uma opção da loja Loja 1, em Inventário › Variações.',
  ),
  recusa(
    R.vinculosEmConflito,
    { grupos: ['Cor'], conta: 'Loja 1' },
    'O grupo Cor tem vínculos em conflito com a loja Loja 1. Corrija em Inventário › Variações.',
  ),
  recusa(
    R.vinculosEmConflito,
    { grupos: ['Cor', 'Cor infantil'], conta: 'Loja 1' },
    'Os grupos Cor e Cor infantil estão vinculados à mesma grade ou opção da loja Loja 1. Deixe o vínculo em um só, em Inventário › Variações.',
  ),
  recusa(
    R.opcoesRepetidas,
    { rotulo1: 'SKU-A', rotulo2: 'SKU-B' },
    'SKU-A e SKU-B ficariam com as mesmas opções na loja. Abra as duas e confira as opções na aba Variações de cada uma, e os vínculos em Inventário › Variações.',
  ),
  recusa(
    R.gruposDiferentes,
    { rotulo: 'SKU-B' },
    'Todas as variações precisam usar os mesmos grupos na loja, com uma opção de cada. SKU-B está diferente. Abra essa variação e confira as opções na aba Variações dela, e os vínculos em Inventário › Variações.',
  ),
  recusa(
    R.semTabelaPreco,
    { conta: 'Loja 1' },
    'A conta Loja 1 não tem tabela de preços. Escolha uma em Canais de venda › Loja Integrada.',
  ),
  recusa(
    R.semPreco,
    { rotulo: 'SKU-A', tabela: 'Varejo', promocional: false },
    'Falta um preço válido de SKU-A na tabela Varejo. Preencha na aba Preço e custo.',
  ),
  recusa(
    R.semPreco,
    { rotulo: 'SKU-A', tabela: 'Promoção', promocional: true },
    'O preço de SKU-A na tabela Promoção não é válido. Corrija ou remova esse preço na aba Preço e custo.',
  ),
  recusa(
    R.semDeposito,
    { conta: 'Loja 1' },
    'A conta Loja 1 não tem depósito. Escolha um em Canais de venda › Loja Integrada.',
  ),
  recusa(
    R.tabelaMedidasAusente,
    {},
    'A tabela de medidas deste produto não foi encontrada. Escolha a tabela de novo, ou deixe o campo vazio.',
  ),
  recusa(
    R.estoqueAmbiguo,
    { rotulo: 'SKU-A' },
    'SKU-A tem dois registros de estoque no mesmo depósito, e o ERP não sabe qual vale. Lance a quantidade certa na aba Estoque desse produto, no depósito da conta, e envie de novo.',
  ),
  recusa(
    R.doisVinculos,
    { rotulo: 'SKU-A', conta: 'Loja 1', ids: [1001, 1002], raiz: false },
    'SKU-A tem mais de um vínculo com a loja Loja 1 (produtos 1001 e 1002). Desvincule esta variação e importe de novo com "Só vincular".',
  ),
  recusa(
    R.doisVinculos,
    { rotulo: 'PAI', conta: 'Loja 1', ids: [1001, 1002], raiz: true },
    'PAI tem mais de um vínculo com a loja Loja 1 (produtos 1001 e 1002). Desvincule o produto inteiro e importe de novo com "Só vincular".',
  ),
  recusa(
    R.vinculoIlegivel,
    { rotulo: 'SKU-A', conta: 'Loja 1', raiz: false },
    'O vínculo de SKU-A com a loja Loja 1 não é válido. Desvincule esta variação e importe de novo com "Só vincular".',
  ),
  recusa(
    R.vinculoIlegivel,
    { rotulo: 'PAI', conta: 'Loja 1', raiz: true },
    'O vínculo de PAI com a loja Loja 1 não é válido. Desvincule o produto inteiro e importe de novo com "Só vincular".',
  ),
  recusa(
    R.familiaQuebrada,
    { caso: 'variacao', rotulo: 'SKU-A' },
    'O vínculo de SKU-A não combina com o do produto principal. Desvincule esta variação e importe de novo com "Só vincular".',
  ),
  recusa(
    R.familiaQuebrada,
    { caso: 'todas' },
    'Os vínculos das variações não combinam com o do produto principal. Desvincule o produto inteiro e importe de novo com "Só vincular".',
  ),
  recusa(
    R.familiaQuebrada,
    { caso: 'raiz', rotulo: 'PAI' },
    'O produto principal PAI está vinculado a uma variação da loja. Desvincule o produto inteiro e importe de novo com "Só vincular".',
  ),
  recusa(
    R.idDeOutroProduto,
    { rotulo: 'SKU-A', id: 1001, nome: 'Camisa antiga' },
    'SKU-A e Camisa antiga estão vinculados ao mesmo produto da loja (1001). Desvincule o que estiver errado.',
  ),
  recusa(R.semCategoria, {}, 'Escolha a categoria da Loja Integrada.'),
  recusa(R.semMarca, {}, 'Escolha a marca da Loja Integrada.'),
  recusa(
    R.descricaoGrande,
    {},
    'A descrição é grande demais. Reduza o texto, ou apague-o do ERP e edite no painel da loja.',
  ),
  recusa(
    R.fluxoFechado,
    { fluxos: ['preco'], novas: [] },
    'Ainda não é possível criar produtos novos por aqui: o envio de preços está desligado, em teste ou mal configurado. Crie no painel da loja e use a importação "Só vincular".',
  ),
  recusa(
    R.fluxoFechado,
    { fluxos: ['estoque'], novas: ['SKU-A', 'SKU-B'] },
    'Ainda não é possível criar variações novas (SKU-A e SKU-B) por aqui: o envio de estoque está desligado, em teste ou mal configurado. Crie no painel da loja e use a importação "Só vincular".',
  ),
  recusa(
    R.fluxoFechado,
    { fluxos: ['preco', 'estoque'], novas: [] },
    'Ainda não é possível criar produtos novos por aqui: o envio de preços e o envio de estoque estão desligados, em teste ou mal configurados. Crie no painel da loja e use a importação "Só vincular".',
  ),
  recusa(
    R.naoVinculado,
    { conta: 'Loja 1' },
    'Este produto não está vinculado à loja Loja 1. Envie o produto primeiro, ou importe com "Só vincular".',
  ),
  recusa(
    R.envioNaoTerminou,
    {},
    'O envio deste produto não terminou. Clique em Enviar com "Mostrar na loja" marcado.',
  ),
];

const C = CODIGO_ANUNCIO_LI;
const CODIGOS = [
  codigo(
    C.categoriaInexistente,
    { nome: 'Camisas', conta: 'Loja 1' },
    'A categoria Camisas não existe mais na loja Loja 1. Escolha outra e envie de novo. Nada foi enviado.',
  ),
  codigo(
    C.marcaInexistente,
    { nome: 'Marca X', conta: 'Loja 1' },
    'A marca Marca X não existe mais na loja Loja 1. Escolha outra e envie de novo. Nada foi enviado.',
  ),
  codigo(
    C.skuJaExiste,
    { sku: 'SKU-A', id: 1001 },
    'O SKU SKU-A já existe na loja (produto 1001). Para usar esse produto, importe com "Só vincular".',
  ),
  codigo(
    C.skuNaLixeira,
    { sku: 'SKU-A', id: 1001 },
    'O SKU SKU-A está na lixeira da loja (produto 1001). Restaure o produto e importe com "Só vincular", ou apague-o de vez no painel da loja.',
  ),
  codigo(
    C.opcaoJaExiste,
    { rotulo: 'SKU-B', id: 1001, sku: 'SKU-A' },
    'A loja já tem uma variação com as mesmas opções de SKU-B: produto 1001, SKU SKU-A. Importe com "Só vincular", ou apague essa variação no painel da loja.',
  ),
  codigo(
    C.opcaoJaExiste,
    { rotulo: 'SKU-B', id: 1001, sku: null },
    'A loja já tem uma variação com as mesmas opções de SKU-B: produto 1001. Importe com "Só vincular", ou apague essa variação no painel da loja.',
  ),
  codigo(
    C.buscaInconclusiva,
    { sku: 'SKU-A' },
    'A loja não respondeu de forma clara à busca pelo SKU SKU-A. Nada foi criado. Tente de novo mais tarde.',
  ),
  codigo(
    C.criacaoIncerta,
    { sku: 'SKU-A' },
    'Não sabemos se SKU-A foi criado na loja. Procure pelo SKU no painel da loja, também na lixeira. Se existir, importe com "Só vincular". Se não existir, marque "Já procurei no painel" e envie de novo.',
  ),
  codigo(
    C.skuDiferente,
    { id: 1001, naLoja: 'SKU-X', noErp: 'SKU-A' },
    'Na loja, o produto 1001 tem o SKU SKU-X; no ERP é SKU-A. Se o SKU mudou no ERP, altere também no painel da loja e envie de novo. Se não mudou, o vínculo pode estar errado: confira.',
  ),
  codigo(
    C.skuDiferente,
    { id: 1001, naLoja: null, noErp: 'SKU-A' },
    'Na loja, o produto 1001 não tem SKU; no ERP é SKU-A. Se o SKU mudou no ERP, altere também no painel da loja e envie de novo. Se não mudou, o vínculo pode estar errado: confira.',
  ),
  codigo(
    C.produtoNaoEncontrado,
    { rotulo: 'SKU-A', id: 1001, pai: false },
    'SKU-A: o produto 1001 não existe mais na loja. Desvincule esta variação e envie de novo para criá-la.',
  ),
  codigo(
    C.produtoNaoEncontrado,
    { rotulo: 'PAI', id: 1000, pai: true },
    'PAI: o produto 1000 não existe mais na loja. Desvincule o produto inteiro e envie de novo para criá-lo.',
  ),
  codigo(
    C.produtoRemovido,
    { rotulo: 'SKU-A', id: 1001 },
    'SKU-A: o produto 1001 está na lixeira da loja. Restaure no painel da loja e tente de novo.',
  ),
  codigo(
    C.produtoBloqueado,
    { rotulo: 'SKU-A', id: 1001 },
    'SKU-A: o produto 1001 está bloqueado na loja. Desbloqueie no painel da loja, ou fale com a Loja Integrada, e tente de novo.',
  ),
  codigo(
    C.familiaDiferente,
    { rotulo: 'SKU-A', pai: false },
    'Na loja, SKU-A pertence a outro produto. Desvincule esta variação e importe com "Só vincular".',
  ),
  codigo(
    C.familiaDiferente,
    { rotulo: 'PAI', pai: true },
    'Na loja, PAI não é um produto com variações. Para criar um novo, mude o SKU do antigo no painel da loja, desvincule o produto inteiro no ERP e envie de novo.',
  ),
  codigo(
    C.gradesDiferentes,
    {},
    'Os grupos de variações do ERP não são os mesmos do produto na loja. A Loja Integrada não permite trocar os grupos de um produto publicado. Volte os grupos, ou crie um produto novo.',
  ),
  codigo(
    C.precoNaoChegou,
    { rotulo: 'SKU-A', motivo: 'falta o preço' },
    'SKU-A foi criado e está oculto. O preço não chegou: falta o preço. Corrija e clique em Enviar.',
  ),
  codigo(
    C.estoqueNaoChegou,
    { rotulo: 'SKU-A', motivo: 'falta o depósito' },
    'SKU-A foi criado e está oculto. O estoque não chegou: falta o depósito. Corrija e clique em Enviar.',
  ),
  codigo(
    C.filhoSemPreco,
    { rotulo: 'SKU-A' },
    'A variação SKU-A está visível na loja sem preço. O produto continua oculto. Veja se ela tem preço no ERP e use "Enviar preços", ou oculte a variação no painel da loja. Depois tente de novo.',
  ),
  codigo(
    C.filhoSemEstoqueGerenciado,
    { rotulo: 'SKU-A' },
    'A variação SKU-A está visível na loja sem controle de estoque. O produto continua oculto. Veja se ela tem estoque no ERP e use "Enviar estoque", ou oculte a variação no painel da loja. Depois tente de novo.',
  ),
  codigo(
    C.semFotos,
    {},
    'Nenhuma foto do produto enviada pelo ERP está na loja. O produto continua oculto. Se houver um aviso sobre as fotos neste envio, siga o que ele pede. Depois, clique em Enviar de novo.',
  ),
  codigo(
    C.recusadoPelaLoja,
    { rotulo: 'SKU-A', status: 400 },
    'A loja recusou SKU-A (erro 400). Se for um produto novo, veja se o SKU já existe no painel da loja, também na lixeira. Se já estava na loja, confira o nome, o peso, as medidas, a categoria e a marca, e tente de novo.',
  ),
  codigo(
    C.recusadoPelaLoja,
    { rotulo: 'SKU-A', status: 400, foto: 'antiga' },
    'A loja não apagou uma foto antiga de SKU-A (erro 400). Apague essa foto no painel da loja e envie de novo.',
  ),
  codigo(
    C.recusadoPelaLoja,
    { rotulo: 'SKU-A', status: 409, foto: 'nova' },
    'A loja não apagou uma foto nova de SKU-A (erro 409). Apague essa foto no painel da loja e envie de novo.',
  ),
  codigo(
    C.dadoPerdido,
    { rotulo: 'PAI', campo: CAMPO_PRODUTO_LI.descricao },
    'O campo Descrição de PAI mudou na loja durante o envio. Pode ter sido o nosso envio ou alguém no painel. O envio parou. Confira no painel da loja antes de enviar de novo.',
  ),
  codigo(
    C.lojaNaoRespondeu,
    { acao: ACAO_ANUNCIO_LI.enviar },
    'A loja não respondeu. Clique em Enviar para continuar.',
  ),
  codigo(
    C.lojaNaoRespondeu,
    { acao: ACAO_ANUNCIO_LI.pausar },
    'A loja não respondeu. O produto ainda pode estar à venda. Clique em Pausar de novo.',
  ),
  codigo(
    C.falhaInterna,
    { acao: ACAO_ANUNCIO_LI.reativar },
    'Uma falha interna parou o trabalho. Clique em Reativar para continuar.',
  ),
  codigo(
    C.falhaInterna,
    { acao: ACAO_ANUNCIO_LI.pausar },
    'Uma falha interna parou o trabalho. O produto ainda pode estar à venda. Clique em Pausar de novo.',
  ),
  codigo(
    C.valvula,
    { acao: ACAO_ANUNCIO_LI.enviar },
    'O envio à Loja Integrada foi desligado no meio. O que já foi criado e não terminou continua oculto. Tente de novo quando ele voltar.',
  ),
  codigo(
    C.valvula,
    { acao: ACAO_ANUNCIO_LI.pausar },
    'O envio à Loja Integrada foi desligado no meio. O produto ainda pode estar à venda. Tente de novo quando ele voltar.',
  ),
  codigo(C.fila, {}, 'Não foi possível começar. Tente de novo.'),
  codigo(
    C.credencial,
    { conta: 'Loja 1' },
    'A conta Loja 1 está sem credencial válida. Abra a conta em Canais de venda › Loja Integrada e confira a credencial.',
  ),
  codigo(
    C.conferencia,
    { acao: ACAO_ANUNCIO_LI.enviar },
    'A conferência encontrou problemas. O que já foi criado e não terminou continua oculto. Corrija os itens da lista e clique em Enviar.',
  ),
  codigo(
    C.conferencia,
    { acao: ACAO_ANUNCIO_LI.pausar },
    'A conferência encontrou problemas. O produto ainda pode estar à venda. Corrija os itens da lista e clique em Pausar.',
  ),
  codigo(
    C.conferencia,
    { acao: ACAO_ANUNCIO_LI.reativar },
    'A conferência encontrou problemas. Corrija os itens da lista e clique em Reativar.',
  ),
  codigo(
    C.comProblemas,
    { n: 1 },
    'O envio terminou, mas 1 item não foi atualizado. Veja a lista.',
  ),
  codigo(
    C.comProblemas,
    { n: 2 },
    'O envio terminou, mas 2 itens não foram atualizados. Veja a lista.',
  ),
  codigo(
    C.semCopiaSegura,
    { rotulo: 'SKU-A', acao: ACAO_ANUNCIO_LI.pausar },
    'Não foi possível pausar SKU-A sem arriscar apagar dados da loja, e nada foi enviado. Confira o produto no painel da loja.',
  ),
];

const N = CODIGO_NOTA_ANUNCIO_LI;
const NOTAS = [
  nota(
    N.naFila,
    { fluxo: 'preco', n: 3, baixar: false },
    'O preço de 3 variações foi para a fila. Este envio não baixa preço.',
  ),
  nota(
    N.naFila,
    { fluxo: 'preco', n: 1, baixar: true },
    'O preço de 1 variação foi para a fila. Este envio pode baixar preço.',
  ),
  nota(N.naFila, { fluxo: 'estoque', n: 2 }, 'O estoque de 2 variações foi para a fila.'),
  nota(
    N.fluxoNaoEnviado,
    { fluxo: 'preco', motivo: 'desligado' },
    'O preço não foi enviado: o envio de preços está desligado ou em teste.',
  ),
  nota(
    N.fluxoNaoEnviado,
    { fluxo: 'estoque', motivo: 'desligado' },
    'O estoque não foi enviado: o envio de estoque está desligado ou em teste.',
  ),
  nota(
    N.fluxoNaoEnviado,
    { fluxo: 'preco', motivo: 'sem-tabela' },
    'O preço não foi enviado: a conta não tem tabela de preços. Escolha uma em Canais de venda › Loja Integrada.',
  ),
  nota(
    N.fluxoNaoEnviado,
    { fluxo: 'estoque', motivo: 'sem-deposito' },
    'O estoque não foi enviado: a conta não tem depósito. Escolha um em Canais de venda › Loja Integrada.',
  ),
  nota(
    N.filaRecusou,
    { fluxo: 'preco', skus: ['SKU-A', 'SKU-B'] },
    'O preço de SKU-A e SKU-B não entrou na fila. Use "Enviar preços".',
  ),
  nota(
    N.filaRecusou,
    { fluxo: 'estoque', skus: ['SKU-A'] },
    'O estoque de SKU-A não entrou na fila. Use "Enviar estoque".',
  ),
  nota(
    N.novasComZero,
    { skus: ['SKU-A'] },
    'Sem estoque no ERP, 1 variação nova entra na loja com zero: SKU-A. Para vender, lance o estoque no ERP.',
  ),
  nota(
    N.novasComZero,
    { skus: ['SKU-A', 'SKU-B', 'SKU-C'] },
    'Sem estoque no ERP, 3 variações novas entram na loja com zero: SKU-A, SKU-B e SKU-C. Para vender, lance o estoque no ERP.',
  ),
  nota(
    N.semEstoqueNoErp,
    { skus: ['SKU-A'] },
    'O ERP nunca teve estoque de SKU-A. A loja mantém o número que já tinha.',
  ),
  nota(
    N.trocadoNaLoja,
    { campo: CAMPO_PRODUTO_LI.marca, antes: 'Marca X', depois: 'Marca Y' },
    'Trocado na loja: Marca, de Marca X para Marca Y.',
  ),
  nota(
    N.trocadoNaLoja,
    { campo: CAMPO_PRODUTO_LI.marca, antes: null, depois: 'Marca Y' },
    'Trocado na loja: Marca, de vazio para Marca Y.',
  ),
  nota(
    N.trocadoNaLoja,
    { campo: CAMPO_PRODUTO_LI.destaque, antes: 'false', depois: 'true' },
    'Trocado na loja: Destaque, de não para sim.',
  ),
  nota(
    N.trocadoNaLoja,
    { campo: CAMPO_PRODUTO_LI.usado, antes: 'true', depois: 'false' },
    'Trocado na loja: Produto usado, de sim para não.',
  ),
  nota(
    N.trocadoNaLoja,
    { campo: CAMPO_PRODUTO_LI.usado, antes: null, depois: 'true' },
    'Trocado na loja: Produto usado, de vazio para sim.',
  ),
  nota(
    N.trocadoNaLoja,
    { campo: CAMPO_PRODUTO_LI.categorias, antes: 'true', depois: '12,34' },
    'Trocado na loja: Categoria, de true para 12,34.',
  ),
  nota(
    N.vazioNoErp,
    { campos: [CAMPO_PRODUTO_LI.peso, CAMPO_PRODUTO_LI.marca] },
    'Vazio no ERP, a loja manteve o dela: Peso e Marca.',
  ),
  nota(
    N.nomeCortado,
    { skus: ['SKU-A'] },
    'O nome de SKU-A está cortado em 100 letras no ERP. A loja manteve o nome completo.',
  ),
  nota(
    N.tabelaNaoEncontrada,
    {},
    'A tabela de medidas deste produto não foi encontrada. A descrição e as fotos da loja não foram mudadas. Escolha a tabela de novo.',
  ),
  nota(
    N.muitasFotos,
    { n: 45 },
    'A loja já tem 45 fotos neste produto. Com as novas passaria de 50, então as fotos não foram trocadas. Apague algumas no painel da loja e envie de novo.',
  ),
  nota(
    N.fotosRecusadas,
    { nomes: ['1'], resultado: 'outras-na-loja' },
    'A loja não aceitou 1 foto: 1. As outras estão na loja. Para tentar de novo, troque o que foi recusado no ERP e envie.',
  ),
  nota(
    N.fotosRecusadas,
    { nomes: ['1', '2'], resultado: 'antigas-mantidas' },
    'A loja não aceitou 2 fotos: 1 e 2. A loja ficou com as fotos antigas. Troque o que foi recusado no ERP, ou espere 24 horas, e envie de novo.',
  ),
  nota(
    N.fotosRecusadas,
    { nomes: ['1', '2'], resultado: 'so-as-outras' },
    'A loja não aceitou 2 fotos: 1 e 2. Só as outras estão na loja. Troque o que foi recusado no ERP, ou espere 24 horas, e envie de novo.',
  ),
  nota(
    N.fotosRecusadas,
    { nomes: ['1', '2'], resultado: 'sem-foto' },
    'A loja não aceitou 2 fotos: 1 e 2. O produto está sem fotos na loja. Envie de novo. Se continuar, troque as fotos no ERP.',
  ),
  nota(
    N.fotoSemArquivo,
    { nomes: ['3'], motivo: 'sem-arquivo' },
    'Foto 3: o arquivo não está no ERP. Coloque a foto de novo.',
  ),
  nota(
    N.fotoSemArquivo,
    { nomes: ['3', '4'], motivo: 'sem-arquivo' },
    'Fotos 3 e 4: os arquivos não estão no ERP. Coloque as fotos de novo.',
  ),
  nota(
    N.fotoSemArquivo,
    { nomes: ['3'], motivo: 'nao-e-imagem' },
    'Foto 3: o arquivo não é uma imagem. Troque a foto.',
  ),
  nota(
    N.fotoSemArquivo,
    { nomes: ['3', '4'], motivo: 'nao-e-imagem' },
    'Fotos 3 e 4: os arquivos não são imagens. Troque as fotos.',
  ),
  nota(
    N.poucosArquivos,
    {},
    'Faltam arquivos de muitas fotos no ERP, então nenhuma foto foi enviada à loja. Coloque essas fotos de novo no ERP.',
  ),
  nota(N.semFotosNoErp, { novo: true }, 'Este produto não tem fotos no ERP. Ele vai sem foto.'),
  nota(
    N.semFotosNoErp,
    { novo: false },
    'Este produto não tem fotos no ERP. A loja mantém as que tem.',
  ),
  nota(
    N.lojaNaoGuardou,
    { campos: [CAMPO_PRODUTO_LI.nome] },
    'A loja não guardou como enviamos: Nome. Confira no painel da loja.',
  ),
  nota(N.jaForaDaLoja, {}, 'O produto já está fora da loja.'),
  nota(
    N.kitAmanha,
    {},
    'O estoque deste kit passa a acompanhar os componentes a partir de amanhã.',
  ),
  nota(N.simulacao, { n: 1 }, 'Simulação: 1 alteração não foi enviada.'),
  nota(N.simulacao, { n: 0 }, 'Simulação: 0 alterações não foram enviadas.'),
  nota(
    N.sobrasNaLoja,
    { ids: [1005, 1006] },
    'A loja tem 2 variações sem vínculo com o ERP: 1005 e 1006. Confira no painel da loja.',
  ),
  nota(
    N.podeExistirOculto,
    { sku: 'SKU-A' },
    'Pode existir um produto oculto com o SKU SKU-A na loja. Procure pelo SKU no painel da loja.',
  ),
  nota(
    N.opcoesDiferentes,
    { rotulos: ['SKU-A', 'SKU-B'] },
    'SKU-A e SKU-B: as opções na loja são diferentes das do ERP. A loja manteve as dela.',
  ),
];

describe.each([
  ['refusals', RECUSAS, codigoRecusaAnuncioLiSchema.options, CODIGO_RECUSA_ANUNCIO_LI],
  ['job codes', CODIGOS, codigoAnuncioLiSchema.options, CODIGO_ANUNCIO_LI],
  ['notes', NOTAS, codigoNotaAnuncioLiSchema.options, CODIGO_NOTA_ANUNCIO_LI],
])('%s', (_nome, casos: readonly Caso<string>[], codigos: readonly string[], nomes) => {
  it.each(casos)('%s', (_codigo, texto, esperado) => {
    expect(texto).toBe(esperado);
  });

  it('every code has its text here and its name in the constant, in order', () => {
    expect([...new Set(casos.map(([c]) => c))]).toEqual(codigos);
    expect(Object.values(nomes)).toEqual(codigos);
  });
});

describe('long lists and field names', () => {
  it('ten items are all shown; the rest is counted', () => {
    const skus = Array.from({ length: 13 }, (_, i) => `SKU-${String(i + 1)}`);
    const texto = (n: number) =>
      mensagemNotaAnuncioLi(N.semEstoqueNoErp, { skus: skus.slice(0, n) });
    expect(texto(10)).toBe(
      'O ERP nunca teve estoque de SKU-1, SKU-2, SKU-3, SKU-4, SKU-5, SKU-6, SKU-7, SKU-8, SKU-9 e SKU-10. A loja mantém o número que já tinha.',
    );
    expect(texto(11)).toContain('SKU-9, SKU-10 e mais 1. A loja');
    expect(texto(13)).toContain('SKU-9, SKU-10 e mais 3. A loja');
  });

  it('what a person calls each field', () => {
    expect(ROTULO_CAMPO_PRODUTO_LI).toEqual({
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
    });
  });
});

describe('how a job’s end is told', () => {
  const NA_VENDA = 'ainda pode estar à venda';
  const params = (
    acao: AcaoAnuncioLi,
  ): { readonly [K in CodigoAnuncioLi]: ParamsAnuncioLi[K] } => ({
    'categoria-inexistente': { nome: 'Categoria A', conta: 'Loja 1' },
    'marca-inexistente': { nome: 'Marca A', conta: 'Loja 1' },
    'sku-ja-existe': { sku: 'SKU-A', id: 501 },
    'sku-na-lixeira': { sku: 'SKU-A', id: 501 },
    'opcao-ja-existe': { rotulo: 'SKU-A', id: 501, sku: null },
    'busca-inconclusiva': { sku: 'SKU-A' },
    'criacao-incerta': { sku: 'SKU-A' },
    'sku-diferente': { id: 501, naLoja: null, noErp: 'SKU-A' },
    'produto-nao-encontrado': { rotulo: 'SKU-A', id: 501, pai: true },
    'produto-removido': { rotulo: 'SKU-A', id: 501 },
    'produto-bloqueado': { rotulo: 'SKU-A', id: 501 },
    'familia-diferente': { rotulo: 'SKU-A', pai: false },
    'grades-diferentes': {},
    'preco-nao-chegou': { rotulo: 'SKU-A', motivo: 'a loja recusou' },
    'estoque-nao-chegou': { rotulo: 'SKU-A', motivo: 'a loja recusou' },
    'filho-sem-preco': { rotulo: 'SKU-A' },
    'filho-sem-estoque-gerenciado': { rotulo: 'SKU-A' },
    'sem-fotos': {},
    'recusado-pela-loja': { rotulo: 'SKU-A', status: 400 },
    'dado-perdido': { rotulo: 'SKU-A', campo: CAMPO_PRODUTO_LI.nome },
    'loja-nao-respondeu': { acao },
    'falha-interna': { acao },
    valvula: { acao },
    fila: {},
    credencial: { conta: 'Loja 1' },
    conferencia: { acao },
    'com-problemas': { n: 2 },
    'sem-copia-segura': { rotulo: 'SKU-A', acao },
  });
  const fim = (acao: AcaoAnuncioLi, c: CodigoAnuncioLi) =>
    mensagemDoFimAnuncioLi(acao, c, params(acao)[c]);

  it.each(codigoAnuncioLiSchema.options)(
    'a Pausar that ends `%s` says once that the product may still be on sale',
    (c) => {
      expect(fim(ACAO_ANUNCIO_LI.pausar, c).split(NA_VENDA)).toHaveLength(2);
    },
  );

  it.each([ACAO_ANUNCIO_LI.enviar, ACAO_ANUNCIO_LI.reativar])(
    'NEAR-MISS: %s is told each code’s own sentence, nothing added',
    (acao) => {
      for (const c of codigoAnuncioLiSchema.options) {
        expect(fim(acao, c)).toBe(mensagemAnuncioLi(c, params(acao)[c]));
      }
    },
  );

  it('a Pausar refused for its credential, written out', () => {
    expect(fim(ACAO_ANUNCIO_LI.pausar, C.credencial)).toBe(
      'A conta Loja 1 está sem credencial válida. Abra a conta em Canais de venda › Loja Integrada e confira a credencial. O produto ainda pode estar à venda.',
    );
  });
});

it('what a click is told, whole', () => {
  expect(MENSAGEM_INICIO_ANUNCIO_LI).toEqual({
    emAndamento:
      'Nada foi feito: já havia uma ação em andamento para este produto nesta loja. Quando ela terminar, tente de novo.',
    fichaDesatualizada: 'O cadastro deste cartão mudou. Recarregue a página.',
    emConflito: 'O anúncio foi alterado por outra ação ao mesmo tempo. Tente de novo.',
    documentoIlegivel:
      'O registro deste anúncio não pode ser lido, e nada pode ser feito com ele. Avise o suporte.',
    pausaNaFila: 'Pedido de pausa na fila. O cartão do produto mostra o resultado.',
    reativacaoNaFila: 'Pedido para voltar à loja na fila. O cartão do produto mostra o resultado.',
    simulacaoNaFila: 'Na fila em modo de teste: nada será gravado na loja.',
    semConfirmacao:
      'Não foi possível confirmar: a ação pode ter entrado na fila. Repetir é seguro.',
    desvinculoParcial:
      'Só parte dos vínculos foi removida: outra ação alterou um deles ao mesmo tempo. Desvincule de novo para terminar.',
  });
});

describe('whose open listing row a Pausar or a Reativar may touch', () => {
  it.each([
    [
      'a Pausar’s, the store did not answer',
      { acao: 'pausar', codigo: 'loja-nao-respondeu' },
      true,
    ],
    ['a Reativar’s, the credential', { acao: 'reativar', codigo: 'credencial' }, true],
    ['NEAR-MISS: a Pausar’s lost value', { acao: 'pausar', codigo: 'dado-perdido' }, false],
    ['NEAR-MISS: an Enviar’s', { acao: 'enviar', codigo: 'loja-nao-respondeu' }, false],
    ['NEAR-MISS: a Pausar’s with no code', { acao: 'pausar' }, false],
    ['NEAR-MISS: a Pausar’s whose code is not text', { acao: 'pausar', codigo: 1 }, false],
    ['NEAR-MISS: no params', undefined, false],
    ['NEAR-MISS: params that are not an object', null, false],
  ])('%s ⇒ %s', (_caso, params, esperado) => {
    expect(avisoAnuncioDeStatusLi(params)).toBe(esperado);
  });
});

describe('why a hidden variation’s price or stock did not arrive', () => {
  const CONTA = 'Canais de venda › Loja Integrada';
  /** Each reason's clause for the price. */
  const DO_PRECO: { readonly [M in MotivoNaoChegouLi]: string } = {
    desligado: 'o envio de preços está desligado ou em teste',
    configuracao: 'a configuração do envio não pôde ser lida',
    'sem-tabela': `a conta não tem tabela de preços. Escolha uma em ${CONTA}`,
    'sem-deposito': `a conta não tem depósito. Escolha um em ${CONTA}`,
    'conta-mudou': 'a tabela de preços ou o depósito da conta mudou durante o envio',
    conta: 'a conta da Loja Integrada não existe mais ou está inativa',
    credencial: 'a credencial da conta precisa ser revista',
    'chamadas-desligadas': 'as chamadas à Loja Integrada estão desligadas',
    vinculo: 'o produto no ERP ou o vínculo dele com a loja mudou',
    'sem-preco-no-erp': 'o ERP não tem um preço que a loja possa mostrar',
    'estoque-indeciso': 'o estoque do ERP não pôde ser decidido',
    leitura: 'a loja não deixou ler o produto',
    'sem-copia':
      'não foi possível guardar uma cópia do que a loja tem antes de enviar; confira o produto no painel da loja',
    'removido-ou-bloqueado': 'o produto foi removido ou bloqueado na loja',
    recusado: 'a loja recusou o envio',
    'preco-zerado': 'a loja ficou com a variação sem preço',
    'estoque-sem-controle': 'a loja ficou sem controle do estoque da variação',
    'nao-confirmado': 'a loja não confirmou o preço enviado',
    'variacao-suspeita':
      'o preço ou a promoção do ERP está muito abaixo do que a loja tem; confira os dois e, se estiverem certos, deixe-os iguais no painel da loja',
  };
  /** The stock's: the price's, but for the one that names the flow. */
  const DO_ESTOQUE: { readonly [M in MotivoNaoChegouLi]: string } = {
    ...DO_PRECO,
    desligado: 'o envio de estoque está desligado ou em teste',
    'nao-confirmado': 'a loja não confirmou o estoque enviado',
  };

  it('lists its reasons, each with its named member', () => {
    expect(motivoNaoChegouLiSchema.options).toEqual([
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
    expect(Object.values(MOTIVO_NAO_CHEGOU_LI).sort()).toEqual(
      [...motivoNaoChegouLiSchema.options].sort(),
    );
  });

  /** The two reasons with nothing to correct but to wait: the send is switched off. */
  const ESPERA: readonly MotivoNaoChegouLi[] = [
    MOTIVO_NAO_CHEGOU_LI.desligado,
    MOTIVO_NAO_CHEGOU_LI.chamadasDesligadas,
  ];
  const depois = (m: MotivoNaoChegouLi) => {
    if (ESPERA.includes(m)) return 'Tente de novo quando o envio voltar.';
    if (m === MOTIVO_NAO_CHEGOU_LI.naoConfirmado) {
      return 'Clique em Enviar de novo em alguns minutos.';
    }
    return 'Corrija e clique em Enviar.';
  };

  it.each(motivoNaoChegouLiSchema.options)('`%s`: the price’s whole sentence', (m) => {
    const params = paramsNaoChegouLi('preco', m, 'SKU-A-1', false);
    expect(mensagemAnuncioLi(C.precoNaoChegou, params)).toBe(
      `SKU-A-1 foi criado e está oculto. O preço não chegou: ${DO_PRECO[m]}. ${depois(m)}`,
    );
  });

  it.each(motivoNaoChegouLiSchema.options)('`%s`: the stock’s whole sentence', (m) => {
    const params = paramsNaoChegouLi('estoque', m, 'SKU-A-1', false);
    expect(mensagemAnuncioLi(C.estoqueNaoChegou, params)).toBe(
      `SKU-A-1 foi criado e está oculto. O estoque não chegou: ${DO_ESTOQUE[m]}. ${depois(m)}`,
    );
  });

  it('a variation the store shows ⇒ the sentence says so, never that it is hidden', () => {
    const M = MOTIVO_NAO_CHEGOU_LI;
    const preco = paramsNaoChegouLi('preco', M.precoZerado, 'SKU-A-1', true);
    const estoque = paramsNaoChegouLi('estoque', M.estoqueSemControle, 'SKU-A-1', true);
    expect(mensagemAnuncioLi(C.precoNaoChegou, preco)).toBe(
      'SKU-A-1 foi criado e está visível na loja. ' +
        'O preço não chegou: a loja ficou com a variação sem preço. Corrija e clique em Enviar.',
    );
    expect(mensagemAnuncioLi(C.estoqueNaoChegou, estoque)).toBe(
      'SKU-A-1 foi criado e está visível na loja. O estoque não chegou: ' +
        'a loja ficou sem controle do estoque da variação. Corrija e clique em Enviar.',
    );
  });

  it('NEAR-MISS: only the switched-off send asks to wait and only an unconfirmed send to click again; every other reason asks for a correction', () => {
    const depoisDe = (m: MotivoNaoChegouLi) =>
      paramsNaoChegouLi('preco', m, 'SKU-A-1', false).depois;
    const opcoes = motivoNaoChegouLiSchema.options;
    expect(opcoes.filter((m) => depoisDe(m) === 'esperar')).toEqual(ESPERA);
    expect(opcoes.filter((m) => depoisDe(m) === 'repetir')).toEqual([
      MOTIVO_NAO_CHEGOU_LI.naoConfirmado,
    ]);
    expect(paramsNaoChegouLi('estoque', MOTIVO_NAO_CHEGOU_LI.desligado, 'SKU-A-1', true)).toEqual({
      rotulo: 'SKU-A-1',
      motivo: 'o envio de estoque está desligado ou em teste',
      visivel: true,
      depois: 'esperar',
    });
    expect(paramsNaoChegouLi('preco', MOTIVO_NAO_CHEGOU_LI.recusado, 'SKU-A-1', false)).toEqual({
      rotulo: 'SKU-A-1',
      motivo: 'a loja recusou o envio',
      visivel: false,
    });
  });

  it('the switched-off flow and a conta without a tabela or a depósito read as their notes do', () => {
    for (const [fluxo, motivo] of [
      ['preco', 'desligado'],
      ['estoque', 'desligado'],
      ['preco', 'sem-tabela'],
      ['estoque', 'sem-deposito'],
    ] as const) {
      expect(mensagemNotaAnuncioLi(N.fluxoNaoEnviado, { fluxo, motivo })).toContain(
        `não foi enviado: ${motivoNaoChegouLi(fluxo, motivo)}.`,
      );
    }
  });

  it('NEAR-MISS: only `desligado` and `nao-confirmado` name the flow, so their two clauses differ', () => {
    const diferentes = motivoNaoChegouLiSchema.options.filter(
      (m) => motivoNaoChegouLi('preco', m) !== motivoNaoChegouLi('estoque', m),
    );
    expect(diferentes).toEqual([
      MOTIVO_NAO_CHEGOU_LI.desligado,
      MOTIVO_NAO_CHEGOU_LI.naoConfirmado,
    ]);
  });
});

describe('how a note names a photo', () => {
  it('by where the ERP keeps it: a variation’s, the main product’s k-th, the chart’s, the list sent', () => {
    expect(nomeDaFotoLi({ de: 'filho', rotulo: 'SKU-A-1' })).toBe('de SKU-A-1');
    expect(nomeDaFotoLi({ de: 'pai', indice: 2 })).toBe('nº 3');
    expect(nomeDaFotoLi({ de: 'tabela' })).toBe('da tabela de medidas');
    expect(nomeDaFotoLi({ de: 'enviada', indice: 1 })).toBe('nº 2 da lista enviada');
  });

  it('the photo notes read with those names', () => {
    const nomes = [
      nomeDaFotoLi({ de: 'filho', rotulo: 'SKU-A-1' }),
      nomeDaFotoLi({ de: 'tabela' }),
    ];
    expect(
      mensagemNotaAnuncioLi(CODIGO_NOTA_ANUNCIO_LI.fotoSemArquivo, {
        nomes,
        motivo: 'sem-arquivo',
      }),
    ).toBe(
      'Fotos de SKU-A-1 e da tabela de medidas: os arquivos não estão no ERP. ' +
        'Coloque as fotos de novo.',
    );
    expect(
      mensagemNotaAnuncioLi(CODIGO_NOTA_ANUNCIO_LI.fotosRecusadas, {
        nomes: [nomeDaFotoLi({ de: 'pai', indice: 0 })],
        resultado: 'outras-na-loja',
      }),
    ).toBe(
      'A loja não aceitou 1 foto: nº 1. ' +
        'As outras estão na loja. Para tentar de novo, troque o que foi recusado no ERP e envie.',
    );
  });
});
