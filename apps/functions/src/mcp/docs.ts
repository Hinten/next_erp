import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import type { Tool } from './types';

/**
 * What each MCP input field means, in pt-BR, for the agent. Kept here and added
 * to the JSON Schema the MCP publishes: in `packages/schemas`, `.describe()` is
 * the screen label (`packages/ui/src/schema/describe.ts`), so it must not carry
 * this text.
 *
 * Keys are paths: `a.b` for a nested field, `a[]` for an array item. A key
 * prefixed with `<tool>:` wins over the shared one. Fields under
 * `alteracoes` use the shared product keys.
 */
const shared: Record<string, string> = {
  // Product identity
  produtoId:
    'ID do documento do produto, não o SKU. Obtenha em buscar_produtos ou obter_produto. Use o ID do produto pai, salvo quando indicado.',
  nome: 'Nome do produto, como aparece no ERP e nos canais. Não invente atributos que não estejam nas fontes.',
  sku: 'SKU: código único do produto no ERP. Não pode repetir o de outro produto.',
  gtin: 'Código de barras GTIN/EAN do fabricante. Use apenas um código real; null remove. Não gere códigos.',
  codPai:
    'Código do pai herdado do cadastro antigo, usado como agrupador. Normalmente não precisa mudar.',
  codFornecedor: 'Código do produto no catálogo do fornecedor.',
  categoriaId:
    'ID da categoria do produto (a categoria define impostos e classificação). null remove. Confira a categoria antes de trocar.',
  publicado:
    'Visibilidade do produto no ERP (rascunho = false). Não publica nem pausa anúncios nos canais. Exige confirmação na revisão.',
  ofereceFreteGratis: 'Se o produto oferece frete grátis nos canais que usam esta opção.',
  ehUsado: 'Produto usado (true) ou novo (false).',
  crossdocking: 'Prazo extra de postagem em dias inteiros (0 ou mais). null remove.',
  custo:
    'Custo unitário em reais. Alimenta as fórmulas das listas de preço. Num kit é calculado pela composição e não pode ser informado.',
  propagatePriceToChildren:
    'Com true (padrão) as variações usam os preços do pai. Com false cada variação mantém seus próprios preços. Exige confirmação.',
  alturaCm:
    'Altura da embalagem em centímetros. Num kit com componentes é calculada pelos componentes e não pode ser informada.',
  larguraCm:
    'Largura da embalagem em centímetros. Num kit com componentes é calculada pelos componentes e não pode ser informada.',
  profundidadeCm:
    'Profundidade (comprimento) da embalagem em centímetros. Num kit com componentes é calculada pelos componentes.',
  pesoLiquidoKg:
    'Peso do produto sem embalagem, em quilos. Num kit com componentes é calculado pelos componentes.',
  pesoBrutoKg:
    'Peso com embalagem, em quilos. É o peso usado no frete. Num kit com componentes é calculado pelos componentes.',
  // Complementary data (extraData)
  extraData:
    'Dados complementares (aba Descrição). Envie só os campos que mudam; os demais são mantidos.',
  'extraData.descricao':
    'Descrição comercial do produto (até 3000 caracteres). Use somente informações das fontes.',
  'extraData.marca': 'Marca do produto. Também é enviada como BRAND aos canais.',
  'extraData.metaDescricao': 'Resumo curto para buscadores (até 255 caracteres).',
  'extraData.keyWords': 'Palavras-chave de busca, uma por item.',
  'extraData.youtube': 'Link ou ID de um vídeo do YouTube do produto.',
  'extraData.condicao': 'Condição: 1 novo, 2 usado, 3 recondicionado.',
  'extraData.coteudoAdulto': 'Marque true se o produto tem conteúdo adulto.',
  'extraData.itensNoKit': 'Quantidade de itens na embalagem vendida (ex.: 3 para um kit com 3).',
  'extraData.googleMerchantData':
    'Dados do feed do Google Merchant Center. Envie só os campos que mudam; null remove o bloco.',
  'extraData.googleMerchantData.id': 'ID do item no Google Merchant Center.',
  'extraData.googleMerchantData.title': 'Título no Google Shopping (até 150 caracteres).',
  'extraData.googleMerchantData.google_product_category':
    'Categoria da taxonomia do Google (ID numérico ou caminho, ex.: "Vestuário e acessórios > Roupas").',
  'extraData.googleMerchantData.product_type': 'Categoria própria da loja, em caminho.',
  'extraData.googleMerchantData.age_group': 'Faixa etária do público, nos valores do Google.',
  'extraData.googleMerchantData.gender': 'Gênero do público, nos valores do Google.',
  'extraData.googleMerchantData.material': 'Material principal.',
  'extraData.googleMerchantData.pattern': 'Estampa ou padrão.',
  // Families
  variacoes:
    'Opções de variação, uma por item: o grupo (ex.: Tamanho) e a opção (ex.: M). O ERP gera uma variação para cada combinação entre grupos. Consulte os IDs em opcoes_catalogo.',
  'variacoes[].grupoId': 'ID do grupo de variações (ex.: Cor, Tamanho), de opcoes_catalogo.',
  'variacoes[].varianteId': 'ID da opção dentro do grupo (ex.: Azul, M), de opcoes_catalogo.',
  reaproveitarEmSku:
    'Para um produto sem variações: SKU da combinação que herda a unidade atual, com estoque, vínculos e histórico.',
  componentes:
    'Composição do kit: cada componente com a quantidade por kit. Custo, peso e dimensões do kit passam a ser calculados.',
  'componentes[].produtoId':
    'ID do produto componente. Use a variação exata quando o componente tem variações.',
  'componentes[].quantidade': 'Unidades deste componente em um kit.',
  listasDePrecoIds:
    'Listas de preço ativas em que o preço inicial é calculado pela fórmula da lista a partir do custo.',
  // Prices
  produtoIds: 'IDs dos produtos pai que receberão o aumento.',
  listaId: 'ID da lista de preço ativa, de opcoes_catalogo com tipo precos.',
  regra:
    'Como calcular o novo preço: recalcular pela fórmula da lista, percentual, acréscimo em reais ou valor fixo. Só aumentos são aceitos.',
  'regra.tipo': 'recalcular, percentual, acrescimo ou valorFixo.',
  'regra.percentual': 'Percentual de aumento: 5 representa 5%.',
  'regra.reais': 'Acréscimo em reais sobre o preço atual.',
  'regra.novoPreco': 'Preço final em reais; precisa ser maior que o atual.',
  // Search
  termo:
    'Texto da busca: início do nome, SKU, GTIN exato, ID do produto ou código de anúncio (MLB ou MLBU).',
  limite: 'Quantidade máxima de resultados.',
  modo: 'automatico tenta todos os tipos; nome, codigo (SKU ou GTIN), documento (ID) e anuncio restringem a busca.',
  prefixo: 'Início do nome para filtrar. Vazio lista tudo.',
  depositoId: 'ID do depósito onde conferir a disponibilidade dos componentes.',
  // Files
  base64: 'Conteúdo do arquivo em base64. Use só em arquivos pequenos; prefira file.',
  file: 'Arquivo anexado na conversa (ChatGPT). O ERP baixa o conteúdo do endereço temporário.',
  'file.file_id': 'ID do arquivo na conversa.',
  'file.download_url': 'Endereço temporário de download fornecido pela conversa.',
  'file.file_name': 'Nome original do arquivo.',
  'file.mime_type': 'Tipo declarado. O ERP confere o conteúdo real.',
  uploadId: 'ID de um envio privado feito por preparar_envios, enviar_foto ou pelo ERP.',
  uploadIds: 'IDs dos envios privados a anexar, na ordem desejada.',
  remover: 'Índices (desde 0) dos itens atuais a remover, como listados em obter_produto.',
  owner: 'product para produto, chart para tabela de medidas.',
  indice: 'Índice da foto (desde 0), como listado em obter_produto em fotos[].indice.',
  variations:
    'Variação de cada nova foto, na ordem de uploadIds: o variantePath da opção, ou null para todas as variações.',
};

const perTool: Record<string, string> = {
  'obter_produto:produtoId': 'ID do produto pai ou de uma variação.',
  'propor_produto:sku':
    'SKU do produto pai: código único no ERP. Use o SKU do fornecedor ou da loja, se existir. Omita para o ERP gerar um SKU único, mostrado na prévia. Não invente um SKU.',
  'simular_variacoes:produtoId': 'ID de um produto existente. Omita para simular por nome e SKU.',
  'simular_variacoes:nome': 'Nome base de um produto ainda não cadastrado.',
  'simular_variacoes:sku': 'SKU base de um produto ainda não cadastrado.',
  'opcoes_catalogo:tipo':
    'variacoes lista grupos e opções de variação; precos lista as listas de preço ativas.',
  'propor_produto:tabelaMedidas':
    'Tabela de medidas do produto, gravada junto com ele na aprovação. Para produtos com variações de tamanho; cada tamanho precisa de uma linha na guia. Omita se não houver tabela adequada.',
  'propor_produto:tabelaMedidas.integracaoId':
    'ID da conta do Mercado Livre cujas guias são conferidas, a mesma usada em buscar_tabelas_medidas.',
  'propor_produto:tabelaMedidas.tabMediId':
    'ID da tabela de medidas no ERP (tabMediId), de buscar_tabelas_medidas ou obter_tabela_medidas.',
  'propor_produto:tabelaMedidas.chartIndex':
    'Índice da guia dentro da tabela, como listado em buscar_tabelas_medidas. Omita para conferir todas as guias da conta.',
  'propor_alteracao_produto:alteracoes':
    'Somente os campos a mudar no produto pai. Campos ausentes ficam como estão.',
  'propor_edicao_completa:alteracoes':
    'Somente os campos a mudar no produto pai. Campos ausentes ficam como estão.',
  'propor_edicao_completa:variacoes':
    'Envie só para incluir combinações: todas as opções do produto, as atuais e as novas. O ERP cria as combinações que faltam e não remove nenhuma.',
  'propor_edicao_completa:detalhesVariacoes':
    'Nome, SKU, GTIN e código no fornecedor de cada combinação nova, uma por item. Para as que já existem use edicoesVariacoes.',
  'propor_edicao_completa:edicoesVariacoes':
    'Variações existentes a editar, uma por item, pelo ID (obter_produto em variacoes[].produtoId). Envie só os campos que mudam.',
  'propor_edicao_completa:ordemVariacoes':
    'Todos os IDs das variações existentes na nova ordem de exibição. As combinações novas entram depois delas. Omita para manter a ordem.',
  'propor_edicao_completa:fotos':
    'Mudanças na galeria: fotos novas, a remover e a ordem final. Leia os índices em obter_produto.',
  'propor_edicao_completa:fotos.novas':
    'Fotos a incluir, no fim da galeria. Envie antes com preparar_envios.',
  'propor_edicao_completa:fotos.novas[].variacao':
    'Opção de variação desta foto: uma opção atual ou incluída em variacoes. Omita para todas as variações.',
  'propor_edicao_completa:fotos.remover':
    'Índices (desde 0) das fotos atuais a remover, como listados em obter_produto.',
  'propor_edicao_completa:fotos.ordem':
    'Nova ordem como permutação desde 0 da lista resultante: fotos mantidas na ordem atual, depois as novas. Omita para manter.',
  'propor_edicao_completa:videos': 'Mudanças nos vídeos: novos, a remover e a ordem final.',
  'propor_edicao_completa:videos.novos':
    'Vídeos a incluir, no fim da lista. Envie antes com preparar_envios (tipo video).',
  'propor_edicao_completa:videos.remover':
    'Índices (desde 0) dos vídeos atuais a remover, como listados em obter_produto.',
  'propor_edicao_completa:videos.ordem':
    'Nova ordem como permutação desde 0 da lista resultante: vídeos mantidos, depois os novos. Omita para manter.',
  'propor_edicao_completa:anexos': 'Mudanças nos anexos: novos, a remover e a ordem final.',
  'propor_edicao_completa:anexos.novos':
    'Anexos a incluir, no fim da lista. Envie antes com preparar_envios (tipo anexo).',
  'propor_edicao_completa:anexos.remover':
    'Índices (desde 0) dos anexos atuais a remover, como listados em obter_produto.',
  'propor_edicao_completa:anexos.ordem':
    'Nova ordem como permutação desde 0 da lista resultante: anexos mantidos, depois os novos. Omita para manter.',
  'propor_alteracao_variacoes:variacoes':
    'Variações a editar, uma por item, identificadas pelo ID (obter_produto em variacoes[].produtoId). Envie só os campos que mudam.',
  'propor_alteracao_variacoes:variacoes[].produtoId': 'ID da variação (produto filho).',
  'propor_alteracao_variacoes:variacoes[].nome': 'Novo nome da variação.',
  'propor_alteracao_variacoes:variacoes[].sku': 'Novo SKU da variação. Não pode repetir.',
  'propor_alteracao_variacoes:variacoes[].gtin':
    'GTIN/EAN real da variação; null remove. Não gere códigos.',
  'propor_alteracao_variacoes:variacoes[].codFornecedor': 'Código da variação no fornecedor.',
  'propor_alteracao_variacoes:ordem':
    'Todos os IDs das variações na nova ordem de exibição. Omita para manter a ordem.',
  'propor_kit:variacoes':
    'Para um kit com variações: a receita de cada variação do kit, uma por item.',
  'propor_kit:variacoes[].produtoId': 'ID da variação do kit.',
  'propor_kit:variacoes[].componentes': 'Componentes desta variação do kit.',
  'propor_kit:variacoes[].componentes[].produtoId': 'ID do produto componente (variação exata).',
  'propor_kit:variacoes[].componentes[].quantidade': 'Unidades deste componente no kit.',
  'ver_foto_produto:id': 'ID do produto pai ou da tabela de medidas.',
  'organizar_fotos:id': 'ID do produto pai ou da tabela de medidas.',
  'organizar_fotos:order':
    'Nova ordem como permutação desde 0 da lista resultante: fotos mantidas na ordem atual, depois as novas na ordem de uploadIds. Omita para manter.',
  'organizar_midia:id': 'ID do produto pai.',
  'organizar_midia:tipo': 'video para a aba Vídeos, anexo para a aba Anexos.',
  'organizar_midia:order':
    'Nova ordem como permutação desde 0 da lista resultante: itens mantidos, depois os novos na ordem de uploadIds. Omita para manter.',
  'organizar_midia:remover':
    'Índices (desde 0) dos vídeos ou anexos atuais a remover, como listados em obter_produto.',
  'enviar_arquivo:tipo':
    'video (MP4 ou MOV, até 30 MiB) ou anexo (PDF, JPEG, PNG ou WebP, até 25 MiB).',
  'enviar_arquivo:nome': 'Nome exibido do arquivo. Padrão: o nome original.',
  'preparar_envios:arquivos':
    'Os arquivos a enviar, um item por arquivo. Peça todos de uma vez: cada um recebe seu próprio ticket.',
  'preparar_envios:arquivos[].tipo':
    'foto (JPEG, PNG ou WebP, até 5 MiB), video (MP4 ou MOV, até 30 MiB) ou anexo (PDF, JPEG, PNG ou WebP, até 25 MiB).',
  'preparar_envios:arquivos[].nome':
    'Nome do arquivo. Aparece na resposta, para casar cada ticket com o arquivo, e no cadastro de vídeos e anexos.',
  'propor_produto:detalhesVariacoes':
    'Nome, SKU, GTIN e código no fornecedor de cada variação criada por esta proposta, uma por item. Envie só os campos conhecidos: os demais são gerados a partir do pai.',
  'propor_produto:detalhesVariacoes[].opcoes':
    'A combinação: exatamente uma opção de cada grupo enviado em variacoes, em qualquer ordem.',
  'propor_produto:detalhesVariacoes[].opcoes[].grupoId': 'ID do grupo, como em variacoes.',
  'propor_produto:detalhesVariacoes[].opcoes[].varianteId':
    'ID da opção dentro do grupo, como em variacoes.',
  'propor_produto:detalhesVariacoes[].nome':
    'Nome da variação. Omita para o ERP gerar a partir do nome do pai e das opções.',
  'propor_produto:detalhesVariacoes[].sku':
    'SKU da variação. Omita para o ERP gerar a partir do SKU do pai. Não pode repetir.',
  'propor_produto:detalhesVariacoes[].gtin':
    'GTIN/EAN real da variação. Não gere códigos: omita quando não souber.',
  'propor_produto:detalhesVariacoes[].codFornecedor': 'Código da variação no fornecedor.',
  'obter_foto:uploadId': 'ID do envio privado da foto.',
  'propor_produto:fotos':
    'Fotos do produto novo, na ordem de exibição. Envie antes com preparar_envios. Aplicadas junto com o produto.',
  'propor_produto:fotos[].uploadId': 'ID do envio privado da foto, de preparar_envios.',
  'propor_produto:fotos[].variacao':
    'Opção de variação desta foto, uma das enviadas em variacoes. Omita para todas as variações.',
  'propor_produto:fotos[].variacao.grupoId': 'ID do grupo da opção, como em variacoes.',
  'propor_produto:fotos[].variacao.varianteId': 'ID da opção dentro do grupo, como em variacoes.',
  'propor_produto:videos':
    'Vídeos do produto novo, na ordem de exibição. Envie antes com preparar_envios (tipo video).',
  'propor_produto:videos[].uploadId': 'ID do envio privado do vídeo, de preparar_envios.',
  'propor_produto:anexos':
    'Anexos do produto novo, na ordem de exibição. Envie antes com preparar_envios (tipo anexo).',
  'propor_produto:anexos[].uploadId': 'ID do envio privado do anexo, de preparar_envios.',
  'consultar_proposta:id':
    'ID da proposta, devolvido pela ferramenta que a criou ou por listar_propostas.',
  'retirar_proposta:id': 'ID da proposta a retirar. Só propostas suas ainda não decididas.',
  'retirar_proposta:revision':
    'Revisão atual da proposta, de consultar_proposta ou listar_propostas. Se mudou, consulte de novo.',
  'retirar_proposta:motivo':
    'Por que a proposta é retirada, por exemplo: substituída pela proposta <id> com descrição e tamanhos.',
};

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `propor_edicao_completa` groups fields other tools document. */
const EDIT = 'propor_edicao_completa';
function sameAs(path: string) {
  if (path.startsWith('detalhesVariacoes[]')) return 'propor_produto:' + path;
  if (path.startsWith('edicoesVariacoes[]'))
    return 'propor_alteracao_variacoes:' + path.replace('edicoesVariacoes', 'variacoes');
  return 'propor_produto:' + path.replace(/^(fotos|videos|anexos)\.nov[ao]s/, '$1');
}

/** The description for one input path of a tool, or undefined. */
export function fieldDoc(tool: string, path: string) {
  const own = perTool[tool + ':' + path] ?? (tool === EDIT ? perTool[sameAs(path)] : undefined);
  if (own) return own;
  const plain =
    tool === 'propor_alteracao_produto' || tool === EDIT ? path.replace(/^alteracoes\./, '') : path;
  return Object.hasOwn(shared, plain) ? shared[plain] : undefined;
}

/** Adds the field descriptions to a tool's JSON Schema, in place. */
export function annotate(tool: string, node: unknown, path = '') {
  if (!object(node)) return node;
  if (object(node.properties))
    for (const [key, child] of Object.entries(node.properties)) {
      const at = path ? path + '.' + key : key;
      const doc = fieldDoc(tool, at);
      if (doc && object(child) && typeof child.description !== 'string') child.description = doc;
      annotate(tool, child, at);
    }
  if (node.items) annotate(tool, node.items, path + '[]');
  for (const key of ['anyOf', 'oneOf'])
    if (Array.isArray(node[key])) for (const branch of node[key]) annotate(tool, branch, path);
  return node;
}

/** Generic catalog guide. Store conventions belong in the context notes. */
export const GUIA_CADASTRO = `# Guia de cadastro de produtos do ERP

## Como trabalhar
1. Leia o contexto com ler_contexto (padrões da loja).
2. Localize o produto com buscar_produtos e leia tudo com obter_produto. Antes de propor, veja em listar_propostas se já existe uma proposta pendente para o mesmo produto ou SKU.
3. Confira as fotos com ver_foto_produto antes de reordenar ou remover.
4. Simule quando houver ferramenta de simulação (simular_variacoes, simular_precos, auditar_kit).
5. Proponha. Toda alteração vira uma proposta que um operador revisa em /produtos/revisoes. Proposta não é alteração aplicada.
Use somente as ferramentas deste MCP. Nunca use navegador nem as telas do ERP para criar, editar, aprovar ou retirar propostas: a revisão é do operador.
Nunca invente medidas, GTIN, marca ou composição. Na dúvida, pergunte.
Trabalhe em uma rodada só: reúna tudo, tire as dúvidas de uma vez, envie os arquivos e faça uma única proposta completa. Cada proposta a mais é outra revisão para o operador.
Uma recusa lista todos os problemas encontrados: corrija todos antes de repetir. Se a resposta trouxer faltando, veja o que consta nas fontes, complete tudo e substitua a proposta uma única vez; o que não consta nas fontes fica vazio e você avisa o operador.

## Propostas
- Uma proposta é uma foto fixa do que você enviou. Ela não pode ser editada pelo MCP.
- Status: draft (bloqueada, não pode ser aprovada), review (aguarda o operador), changes (o operador pediu ajustes: leia comment), conflict (o cadastro mudou depois da proposta), applied (aplicada), rejected (rejeitada), withdrawn (retirada). sending, validation e unconfirmed indicam um envio a um canal em andamento: não mexa.
- Para corrigir uma proposta em draft, review, changes ou conflict:
  1. Leia a entrada enviada com consultar_proposta (campo input) e a revisão atual.
  2. Crie a proposta corrigida, completa, com um requestId novo e com substitui (id e revisão da antiga). A antiga é retirada na mesma operação; se ela já foi aprovada ou mudou, nada é criado.
- Use retirar_proposta (id, revisão atual e motivo) só para desistir de uma proposta sem criar outra.
- Reutilize um requestId só para repetir exatamente a mesma chamada (por exemplo, depois de uma falha de rede). Com outros dados ele é recusado.
- Se a resposta trouxer propostasPendentesMesmoSku, retire com retirar_proposta as antigas que a nova substitui.
- Uma proposta aprovada, aplicada ou em envio não pode ser retirada, nem um conflict que surgiu depois da aprovação (o operador resolve). Para desfazer o efeito, proponha uma nova alteração.

## Produto novo
- Coloque tudo o que já sabe no primeiro propor_produto: nome, SKU (se houver; senão o ERP gera), descrição e marca (extraData), categoria, medidas, custo, listas de preço, variações, nome, SKU, GTIN e código no fornecedor de cada variação (detalhesVariacoes), a tabela de medidas (tabelaMedidas), e as fotos, vídeos e anexos (fotos, videos, anexos).
- O produto só existe depois que o operador aprovar a proposta. O ID do novo produto é o ID da proposta (produtoId em consultar_proposta).
- Até lá, nenhuma ferramenta age sobre ele: propor_alteracao_produto, propor_alteracao_variacoes, organizar_fotos, organizar_midia, propor_vinculo_tabela e as ferramentas de anúncio falham porque o produto ainda não existe. Não tente contornar.
- propor_vinculo_tabela vincula uma tabela de medidas a um produto que já existe. Use-a depois da aprovação quando a tabela não foi informada no próprio propor_produto.
- Envie antes todos os arquivos com preparar_envios e inclua os uploadIds no propor_produto (os envios expiram em 7 dias). Quando listar_propostas mostrar applied, siga com as propostas que dependem do produto.

## Produto existente
- Para mais de um tipo de mudança, faça um único propor_edicao_completa: dados do pai (alteracoes), combinações novas (variacoes e detalhesVariacoes), variações atuais (edicoesVariacoes e ordemVariacoes), fotos, videos e anexos.
- As partes são aplicadas nesta ordem: pai, variações, mídia. As combinações novas herdam o peso e as dimensões já alterados, e uma foto pode citar uma opção incluída na mesma proposta.
- Para uma única mudança simples, as ferramentas específicas continuam valendo: propor_alteracao_produto, propor_variacoes, propor_alteracao_variacoes, organizar_fotos e organizar_midia.
- Aumentos de preço, composição de kit, tabela de medidas e anúncios têm propostas próprias.

## Família de produtos
- Todo produto vendável tem um pai. As variações são produtos filhos com paiId apontando para o pai.
- SKU do pai: use o do fornecedor ou da loja, se existir. Senão, omita o sku em propor_produto e o ERP gera um SKU único, mostrado na prévia. Nunca invente um SKU.
- Um produto sem variações tem um único filho implícito, mantido pelo ERP. Edite sempre o pai.
- Edite o pai com propor_alteracao_produto. As variações nascem com as dimensões e o peso do pai, e com nome e SKU gerados a partir do pai e da opção; num produto novo, informe nome, SKU, GTIN e código no fornecedor de cada variação em detalhesVariacoes; num produto existente, use propor_alteracao_variacoes.
- As variações vêm de grupos (ex.: Cor, Tamanho) e suas opções. O ERP gera uma variação por combinação. Para incluir combinações use propor_variacoes, sempre listando também as opções já existentes. O MCP não remove variações.

## Tabela de medidas
- Um produto com variações de tamanho (roupas, calçados) usa uma tabela de medidas. A tabela vale para o produto inteiro, em todas as contas e canais.
- Antes de propor um produto novo com tamanhos, procure a tabela com buscar_tabelas_medidas e confira com obter_tabela_medidas que cada tamanho escolhido em variacoes tem uma linha na guia.
- Envie a tabela em tabelaMedidas de propor_produto: ela é gravada junto com o produto, na mesma aprovação. Não espere a aprovação do produto para vinculá-la.
- Para um produto já cadastrado, use propor_vinculo_tabela.
- Não existe tabela adequada? Proponha uma com propor_tabela_medidas a partir de uma fonte, sem inventar medidas.

## Kits
- Um kit é um produto cuja composição lista outros produtos e quantidades.
- Custo, peso e dimensões do kit são calculados a partir dos componentes. Não informe esses campos num kit.
- Peso e dimensões de um kit com componentes são calculados no momento do uso (publicação nos canais e frete), nunca lidos do cadastro do kit. Nas consultas, um kit com componentes nunca mostra valores salvos no kit: mostra os calculados ou null, e dimensoesDoKit diz se o cálculo foi feito e, se foi recusado, quais produtos conferir. Sem nenhum componente com as três medidas, os canais recusam a publicação: meça os componentes, não o kit.
- Um kit sem componentes é tratado como produto comum: peso e dimensões são os do cadastro.
- Kit com variações tem uma receita por variação. Componentes com variação devem apontar para a variação exata.
- Kit virtual não é criado pelo MCP.

## Preços
- Cada lista de preço tem uma fórmula baseada no custo. propor_produto pode calcular o preço inicial nas listas indicadas.
- propor_precos aceita somente aumentos. Reduções são feitas no ERP.
- propagatePriceToChildren = true faz as variações usarem os preços do pai.

## Descrição e Google
- extraData guarda descrição, marca, metadescrição, palavras-chave, YouTube, condição, conteúdo adulto, itens no kit e o bloco do Google Merchant.
- Envie somente os campos que mudam.

## Fotos, vídeos e anexos
- Para enviar arquivos do seu computador, chame preparar_envios com todos eles e rode o comando curl devolvido, uma vez por arquivo, um de cada vez. Cada ticket serve para um arquivo e vale 10 minutos. Não passe fotos em base64.
- Sem acesso à rede ou ao terminal? Peça ao operador a permissão de rede ou que envie as fotos no ERP, em Revisões de produtos > Enviar fotos, e cole os códigos. No ChatGPT, use enviar_foto e enviar_arquivo com o arquivo anexado.
- Antes de enviar, não há como ligar uma foto a uma variação: guarde qual uploadId é de qual opção e informe em variacao.
- Produto novo: envie primeiro todas as fotos, vídeos e anexos. Depois faça um único propor_produto com tudo: dados, variações, fotos, videos e anexos. Uma aprovação cria o produto com a mídia.
- Em propor_produto, a ordem de fotos é a ordem de exibição. Para uma foto de uma opção, informe em variacao uma das opções enviadas em variacoes.
- Produto existente: organizar_fotos adiciona, remove e ordena fotos; cada foto vale para todas as variações ou para uma opção (variantePath). organizar_midia faz o mesmo com vídeos e anexos.
- Depois da aprovação, o operador marca os canais de cada vídeo na aba Vídeos.
- Os arquivos ficam privados até a aprovação. Os envios expiram em 7 dias: a proposta precisa ser aprovada antes disso.

## Publicação
- publicado controla só a visibilidade no ERP. Não publica, pausa nem altera anúncios nos canais.

## Fora do MCP
Estoque, impostos, reduções de preço, kit virtual, exclusão de variações e anúncios dos canais (exceto as ferramentas de anúncio do Mercado Livre).`;

export const docsTools: Record<string, Tool> = {
  guia_cadastro: {
    description:
      'Leia primeiro: explica a estrutura do cadastro (família, variações, tabela de medidas, kits, preços, descrição, fotos, vídeos, anexos, publicação) e o fluxo recomendado.',
    schema: z.strictObject({}),
    permissions: PERM.produto.read,
    kind: 'read',
    async run() {
      return { preview: { guia: GUIA_CADASTRO } };
    },
  },
};
