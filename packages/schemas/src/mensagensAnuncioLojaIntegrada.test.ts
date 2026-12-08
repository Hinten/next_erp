import { describe, expect, it } from 'vitest';
import { ACAO_ANUNCIO_LI } from './anuncioLojaIntegrada';
import { CAMPO_PRODUTO_LI, campoProdutoLiSchema } from './comparacaoProdutoLojaIntegrada';
import {
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  ROTULO_CAMPO_PRODUTO_LI,
  codigoAnuncioLiSchema,
  codigoNotaAnuncioLiSchema,
  codigoRecusaAnuncioLiSchema,
  mensagemAnuncioLi,
  mensagemNotaAnuncioLi,
  mensagemRecusaAnuncioLi,
  type CodigoAnuncioLi,
  type CodigoNotaAnuncioLi,
  type CodigoRecusaAnuncioLi,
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
    'Só é possível enviar à Loja Integrada produtos com variações. Crie ao menos uma na aba Variações do produto (por exemplo, "Único").',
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
    R.semOpcoes,
    { rotulo: 'SKU-A' },
    'A variação SKU-A não tem opções escolhidas (cor, tamanho...). Escolha as opções na aba Variações do produto principal.',
  ),
  recusa(
    R.varianteInexistente,
    { rotulo: 'SKU-A' },
    'A variação SKU-A usa uma opção que não existe mais no ERP. Escolha as opções de novo na aba Variações do produto principal.',
  ),
  recusa(
    R.varianteSemOpcao,
    { grupo: 'Cor', variante: 'Azul', conta: 'Loja 1' },
    'Vincule Cor › Azul a uma opção da loja Loja 1, em Inventário › Variações.',
  ),
  recusa(
    R.vinculosEmConflito,
    { grupo: 'Cor', conta: 'Loja 1' },
    'O grupo Cor tem vínculos em conflito com a loja Loja 1. Corrija em Inventário › Variações.',
  ),
  recusa(
    R.opcoesRepetidas,
    { rotulo1: 'SKU-A', rotulo2: 'SKU-B' },
    'SKU-A e SKU-B ficariam com as mesmas opções na loja. Confira as opções das duas no produto e os vínculos em Inventário › Variações.',
  ),
  recusa(
    R.gruposDiferentes,
    { rotulo: 'SKU-B' },
    'Todas as variações precisam usar os mesmos grupos na loja, com uma opção de cada. SKU-B está diferente. Confira as opções dela no produto e os vínculos em Inventário › Variações.',
  ),
  recusa(
    R.semTabelaPreco,
    { conta: 'Loja 1' },
    'A conta Loja 1 não tem tabela de preços. Escolha uma em Canais de venda › Loja Integrada.',
  ),
  recusa(
    R.semPreco,
    { rotulo: 'SKU-A', tabela: 'Varejo' },
    'Falta um preço válido de SKU-A na tabela Varejo. Preencha na aba Preço e custo.',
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
    'SKU-A tem dois registros de estoque no mesmo depósito. Deixe um só registro nesse depósito e envie de novo.',
  ),
  recusa(
    R.doisVinculos,
    { rotulo: 'SKU-A', conta: 'Loja 1', ids: [1001, 1002], raiz: false },
    'SKU-A tem dois vínculos com a loja Loja 1 (produtos 1001 e 1002). Desvincule esta variação e importe de novo com "Só vincular".',
  ),
  recusa(
    R.doisVinculos,
    { rotulo: 'PAI', conta: 'Loja 1', ids: [1001, 1002], raiz: true },
    'PAI tem dois vínculos com a loja Loja 1 (produtos 1001 e 1002). Desvincule o produto inteiro e importe de novo com "Só vincular".',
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
    { rotulo: 'SKU-A', raiz: false },
    'O vínculo de SKU-A não combina com o do produto principal. Desvincule o produto inteiro e importe de novo com "Só vincular".',
  ),
  recusa(
    R.familiaQuebrada,
    { rotulo: 'PAI', raiz: true },
    'O produto principal PAI está vinculado a uma variação da loja. Desvincule o produto inteiro e importe de novo com "Só vincular".',
  ),
  recusa(
    R.idDeOutroProduto,
    { id: 1001, nome: 'Camisa antiga' },
    'O produto 1001 da loja já está vinculado a outro produto do ERP: Camisa antiga. Desvincule um dos dois.',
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
    { fluxo: 'preco' },
    'Ainda não é possível criar produtos novos por aqui: o envio de preços está desligado, em teste ou mal configurado. Crie no painel da loja e use a importação "Só vincular".',
  ),
  recusa(
    R.fluxoFechado,
    { fluxo: 'estoque' },
    'Ainda não é possível criar produtos novos por aqui: o envio de estoque está desligado, em teste ou mal configurado. Crie no painel da loja e use a importação "Só vincular".',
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
    'SKU-A: o produto 1001 está na lixeira da loja. Restaure no painel da loja e envie de novo.',
  ),
  codigo(
    C.produtoBloqueado,
    { rotulo: 'SKU-A', id: 1001 },
    'SKU-A: o produto 1001 está bloqueado na loja. Desbloqueie no painel da loja, ou fale com a Loja Integrada, e envie de novo.',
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
    'Nenhuma foto do produto foi aceita pela loja. O produto continua oculto. Clique em Enviar para tentar de novo. Se continuar, troque as fotos no ERP.',
  ),
  codigo(
    C.recusadoPelaLoja,
    { rotulo: 'SKU-A', status: 400 },
    'A loja recusou SKU-A (erro 400). Se for um produto novo, veja se o SKU já existe no painel da loja, também na lixeira.',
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
    'A loja não respondeu. Clique em Pausar para continuar.',
  ),
  codigo(
    C.falhaInterna,
    { acao: ACAO_ANUNCIO_LI.reativar },
    'O envio parou por uma falha interna. Clique em Reativar para continuar.',
  ),
  codigo(
    C.valvula,
    {},
    'O envio à Loja Integrada foi desligado no meio. O que já foi criado e não terminou continua oculto. Tente de novo quando ele voltar.',
  ),
  codigo(C.fila, {}, 'Não foi possível iniciar o envio. Tente de novo.'),
  codigo(
    C.credencial,
    { conta: 'Loja 1' },
    'A conta Loja 1 está sem credencial válida. Abra a conta em Canais de venda › Loja Integrada e confira a credencial.',
  ),
  codigo(
    C.conferencia,
    {},
    'O envio parou na conferência. Corrija os itens da lista e clique em Enviar. O que já foi criado e não terminou continua oculto.',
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
];

const N = CODIGO_NOTA_ANUNCIO_LI;
const NOTAS = [
  nota(
    N.naFila,
    { n: 3, baixar: false },
    'Preço e estoque de 3 variações foram para a fila. Este envio não baixa preço.',
  ),
  nota(
    N.naFila,
    { n: 1, baixar: true },
    'Preço e estoque de 1 variação foram para a fila. Este envio pode baixar preço.',
  ),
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
    { skus: ['SKU-A', 'SKU-B'] },
    'Preço e estoque de SKU-A e SKU-B não entraram na fila. Use "Enviar preços" e "Enviar estoque".',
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
    'A loja não aceitou 1 foto: 1. As outras estão na loja. Para tentar de novo, troque essas fotos no ERP e envie.',
  ),
  nota(
    N.fotosRecusadas,
    { nomes: ['1', '2'], resultado: 'antigas-mantidas' },
    'A loja não aceitou 2 fotos: 1 e 2. A loja ficou com as fotos antigas. Troque essas fotos no ERP, ou espere 24 horas, e envie de novo.',
  ),
  nota(
    N.fotosRecusadas,
    { nomes: ['1', '2'], resultado: 'so-as-outras' },
    'A loja não aceitou 2 fotos: 1 e 2. Só as outras estão na loja. Troque essas fotos no ERP, ou espere 24 horas, e envie de novo.',
  ),
  nota(
    N.fotosRecusadas,
    { nomes: ['1', '2'], resultado: 'sem-foto' },
    'A loja não aceitou 2 fotos: 1 e 2. O produto está sem fotos na loja. Envie de novo. Se continuar, troque as fotos no ERP.',
  ),
  nota(
    N.fotoSemArquivo,
    { nome: '3', motivo: 'sem-arquivo' },
    'Foto 3: o arquivo não está no ERP. Coloque a foto de novo na aba Fotos do produto.',
  ),
  nota(
    N.fotoSemArquivo,
    { nome: '3', motivo: 'nao-e-imagem' },
    'Foto 3: o arquivo não é uma imagem. Troque a foto na aba Fotos do produto.',
  ),
  nota(
    N.poucosArquivos,
    {},
    'Faltam arquivos de muitas fotos no ERP, então as fotos da loja não foram trocadas. Coloque essas fotos de novo na aba Fotos do produto.',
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
  nota(N.simulacao, { n: 1 }, 'Simulação: 1 alteração. Nada foi enviado.'),
  nota(N.simulacao, { n: 0 }, 'Simulação: 0 alterações. Nada foi enviado.'),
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
    { rotulo: 'SKU-A' },
    'SKU-A: as opções na loja são diferentes das do ERP. A loja manteve as dela.',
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
    const skus = Array.from({ length: 13 }, (_, i) => `S${String(i + 1)}`);
    const texto = (n: number) =>
      mensagemNotaAnuncioLi(N.semEstoqueNoErp, { skus: skus.slice(0, n) });
    expect(texto(10)).toBe(
      'O ERP nunca teve estoque de S1, S2, S3, S4, S5, S6, S7, S8, S9 e S10. A loja mantém o número que já tinha.',
    );
    expect(texto(13)).toBe(
      'O ERP nunca teve estoque de S1, S2, S3, S4, S5, S6, S7, S8, S9, S10 e mais 3. A loja mantém o número que já tinha.',
    );
  });

  it('every product field has its own name', () => {
    const nomes = campoProdutoLiSchema.options.map((c) => ROTULO_CAMPO_PRODUTO_LI[c]);
    expect(new Set(nomes).size).toBe(campoProdutoLiSchema.options.length);
    expect(nomes).not.toContain('');
  });
});
