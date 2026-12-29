import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SHOPEE_ADD_KIT_ITEM_PATH,
  SHOPEE_DELETE_ITEM_PATH,
  SHOPEE_ERROR_KIND,
  SHOPEE_UPDATE_KIT_ITEM_PATH,
  ShopeeApiError,
  ShopeeError,
} from '@delfrance/integrations-shopee';

import { erroContidoPorConta } from '../core/containment';
// ⚠️ `respond.ts` imports `next/server` and is therefore NOT Next-free — which is
// exactly why no MODULE under `anuncios/` may import it (the Cloud Functions
// bundle reaches this folder through the link trigger). A TEST may: it never
// reaches that bundle, and the property under test is precisely that the two
// sides agree about these two classes.
import { isShopeeError } from '../core/respond';
import * as constantes from './constantesAnuncio';
import {
  ETAPA_PUBLICACAO,
  MOTIVO_PROBLEMA_PUBLICACAO,
  MOTIVO_PUBLICACAO_BLOQUEADA,
  ShopeePublishBlockedError,
  ShopeePublishRejectedError,
  cabecalhoDaRecusa,
  limitarMensagemProblema,
  temProblemaDeBloqueio,
  type ProblemaDeBloqueio,
  type ProblemaPublicacao,
} from './errosPublicacao';
import { MOTIVO_TAX_INFO_OMITIDO } from './taxInfoPublicacao';

const PRODUTO_ID = 'prod-fixture-1';
const ITEM_ID = 2500139861;
const MAX_MENSAGEM_PROBLEMA = constantes.MAX_MENSAGEM_PROBLEMA;

/**
 * As DEZENOVE recusas de kit nativo do núcleo (passo 19, PR 5) — chaves de
 * `MOTIVO_PUBLICACAO_BLOQUEADA`, todas produzidas em `kits/planoKit.ts`. (As
 * sete só do despachante entraram com o PR 7 e o #1911, e `recriacao-sem-diferenca` com o
 * PR 6, cada uma junto do seu produtor.)
 */
const CHAVES_DO_NUCLEO_DO_KIT = [
  'kitSemUnidadeVendavel',
  'kitSemComponentes',
  'kitVariacoesDemais',
  'kitDoisEixos',
  'kitComponenteUnicoQuantidade',
  'kitSemSku',
  'kitSkuComEspacos',
  'kitSkuRepetido',
  'componenteNaoPublicado',
  'componenteSemModelo',
  'componenteEKitNativo',
  'componenteAnuncioInativo',
  'componentesForaDaFaixa',
  'principalObrigatorio',
  'principalInvalido',
  'kitJaExisteNaShopee',
  'buscaDeKitIncompleta',
  'vinculosAmbiguos',
  'vinculoSubstituido',
] as const satisfies readonly (keyof typeof MOTIVO_PUBLICACAO_BLOQUEADA)[];

const RECUSAS_DE_KIT_DO_NUCLEO: readonly string[] = CHAVES_DO_NUCLEO_DO_KIT.map(
  (chave) => MOTIVO_PUBLICACAO_BLOQUEADA[chave],
);

/**
 * As SETE recusas que só o DESPACHO da publicação produz — chaves de
 * `MOTIVO_PUBLICACAO_BLOQUEADA`, todas em `kits/armaDePublicacao.ts`: as cinco do
 * passo 19 (PR 7) e as duas de RASCUNHO do #1911 (P1, D3: um rascunho nunca é
 * vivo — só um `--link` nomeado o publica).
 */
const CHAVES_DO_DESPACHO = [
  'kitVirtualSemKit',
  'converterSemAnuncioComum',
  'converterSemKit',
  'jaEKitNativo',
  'opcaoDeKitEmAnuncioComum',
  'rascunhoEmKitVirtual',
  'rascunhoNaoNomeado',
] as const satisfies readonly (keyof typeof MOTIVO_PUBLICACAO_BLOQUEADA)[];

/**
 * As CINCO recusas da criação INCERTA (#1911, P5, D5 + K1-7) — chaves de
 * `MOTIVO_PUBLICACAO_BLOQUEADA`, todas em `anuncios/criacaoIncerta.ts`: a busca
 * (ENSURE) que um rascunho em `incerta` roda, sob a trava, antes de qualquer
 * segundo `add_item` — e que RECUSA sempre que não prova que a tentativa
 * anterior não criou nada —, mais (batch-B review, round 4) a da expectativa de
 * uma atestação num rascunho que já não registra a tentativa
 * (`criacao-incerta-encerrada`): a reserva a lança ANTES de qualquer busca, mas
 * a frase mora no mesmo arquivo (`problemaDaAtestacaoSemCriacaoIncerta`).
 */
const CHAVES_DA_CRIACAO_INCERTA = [
  'criacaoIncertaAmbigua',
  'buscaDeAnuncioIncompleta',
  'criacaoIncertaSemSku',
  'criacaoIncertaJaVinculada',
  'criacaoIncertaEncerrada',
] as const satisfies readonly (keyof typeof MOTIVO_PUBLICACAO_BLOQUEADA)[];

/**
 * As TRÊS recusas da PRIMEIRA criação (#1911, P5b — Lucas, 2026-10-26) — chaves
 * de `MOTIVO_PUBLICACAO_BLOQUEADA`, também em `anuncios/criacaoIncerta.ts`
 * (`problemasDoAnuncioExistente`): a busca por SKU que um rascunho `livre` roda,
 * sob a trava, antes do PRIMEIRO `add_item` — o espelho da busca de SKU do kit.
 */
const CHAVES_DO_ANUNCIO_EXISTENTE = [
  'anuncioExistenteSemVinculo',
  'anuncioExistenteDeOutroProduto',
  'buscaDeAnuncioExistenteIncompleta',
] as const satisfies readonly (keyof typeof MOTIVO_PUBLICACAO_BLOQUEADA)[];

function problemaDeBloqueio(
  motivo: ProblemaDeBloqueio['motivo'],
  campo: string | null = null,
  mensagem = 'mecanismo',
): ProblemaDeBloqueio {
  return { campo, motivo, mensagem };
}

function bloqueado(
  problemas: readonly [ProblemaDeBloqueio, ...ProblemaDeBloqueio[]] = [
    problemaDeBloqueio(MOTIVO_PUBLICACAO_BLOQUEADA.semPeso, 'weight'),
  ],
  itemId: number | null = null,
) {
  return new ShopeePublishBlockedError({ produtoId: PRODUTO_ID, itemId, problemas });
}

function recusado(
  problemas: readonly ProblemaPublicacao[] = [],
  shopeeCode = 'product.error_param',
) {
  return new ShopeePublishRejectedError({
    etapa: ETAPA_PUBLICACAO.addItem,
    shopeeCode,
    produtoId: PRODUTO_ID,
    itemId: null,
    problemas,
  });
}

describe('MOTIVO_PUBLICACAO_BLOQUEADA', () => {
  it('1 — o vocabulário bloqueado é EXATAMENTE estes sessenta slugs', () => {
    // A PERSISTED vocabulary (`falhaPublicacao.motivo` e
    // `falhaPublicacao.problemas[].motivo`). Esta lista É o pino: o
    // `as const satisfies` garante o TIPO dos valores, mas não impede que um
    // membro seja renomeado nos DOIS lugares de uma vez — que é exatamente o
    // refactor silencioso que órfã toda linha já escrita. A igualdade de
    // conjunto contra literais é o que fica vermelho aí.
    // ⚠️ `produto-e-kit` teve o PREDICADO estreitado no passo 12 (#1520) — hoje
    // ele é o kit NATIVO da Shopee (`kitNativo` no vínculo, `ehKitVirtual` na
    // primeira publicação), nunca o `ehKit` do ERP. O SLUG não mudou, e é por
    // isso que as recusas já gravadas continuam legíveis.
    // ⚠️ O passo 19 (PR 5, o núcleo do kit) acrescentou DEZENOVE recusas de kit
    // nativo — todas decididas LENDO, antes de qualquer escrita na Shopee —, o
    // PR 6 a rede de segurança da recriação (`recriacao-sem-diferenca`) e o PR 7
    // as CINCO recusas do despacho da publicação. O #1911 (P1) acrescentou as
    // DUAS de rascunho do mesmo despacho (`rascunho-em-kit-virtual`,
    // `rascunho-nao-nomeado`), o P3 a da MARCA não escolhida do rascunho
    // (`marca-nao-escolhida`, produzida pela montagem — D10) e o P5 as QUATRO da
    // criação INCERTA (`criacaoIncerta.ts`, D5 + K1-7: a busca que reencontra o
    // anúncio antes de qualquer segundo `add_item`, e recusa quando não prova).
    // O P5b acrescentou as TRÊS da PRIMEIRA criação (`criacaoIncerta.ts`
    // também: a busca por SKU antes do primeiro `add_item` de um rascunho), e
    // o round 4 da revisão do lote B a da expectativa de uma atestação num
    // rascunho que já não registra a criação incerta (`criacao-incerta-encerrada`
    // — antes, o `-ja-vinculada` sem acao, o mesmo formato da busca que rodou).
    // O #2015 (Lucas D2) acrescentou `logistica-nao-confirmada`: o canal
    // obrigatório cujo tamanho/tarifa só uma lista gravada tem, sem registro de
    // que ESTE app a gravou. O #2099 (CPY-4) acrescentou
    // `logistica-sem-valor-gravado`: o MESMO canal quando essa lista não guarda
    // valor utilizável nenhum — o remédio também é importar o anúncio.
    expect([...Object.values(MOTIVO_PUBLICACAO_BLOQUEADA)].sort()).toEqual([
      'anuncio-existente-de-outro-produto',
      'anuncio-existente-sem-vinculo',
      'atributo-obrigatorio',
      'busca-de-anuncio-existente-incompleta',
      'busca-de-anuncio-incompleta',
      'busca-de-kit-incompleta',
      'categoria-invalida',
      'combinacao-duplicada',
      'componente-anuncio-inativo',
      'componente-e-kit-nativo',
      'componente-nao-publicado',
      'componente-sem-modelo',
      'componentes-fora-da-faixa',
      'converter-sem-anuncio-comum',
      'converter-sem-kit',
      'criacao-incerta-ambigua',
      'criacao-incerta-encerrada',
      'criacao-incerta-ja-vinculada',
      'criacao-incerta-sem-sku',
      'descricao-fora-da-faixa',
      'estoque-abaixo-do-minimo',
      'filho-sem-preco',
      'ja-e-kit-nativo',
      'kit-componente-unico-quantidade',
      'kit-dois-eixos',
      'kit-ja-existe-na-shopee',
      'kit-sem-componentes',
      'kit-sem-sku',
      'kit-sem-unidade-vendavel',
      'kit-sku-com-espacos',
      'kit-sku-repetido',
      'kit-variacoes-demais',
      'kit-virtual-sem-kit',
      'listagem-removida',
      'logistica-nao-confirmada',
      'logistica-sem-canal',
      'logistica-sem-valor-gravado',
      'marca-nao-escolhida',
      'marca-sem-nome',
      'nome-fora-da-faixa',
      'opcao-de-kit-em-anuncio-comum',
      'opcoes-demais',
      'preco-fora-da-faixa',
      'principal-invalido',
      'principal-obrigatorio',
      'produto-e-filho',
      'produto-e-kit',
      'rascunho-em-kit-virtual',
      'rascunho-nao-nomeado',
      'recriacao-sem-diferenca',
      'sem-descricao',
      'sem-dimensoes',
      'sem-fotos',
      'sem-gtin',
      'sem-nome',
      'sem-peso',
      'sem-preco',
      'variacao-sem-vinculo',
      'vinculo-substituido',
      'vinculos-ambiguos',
    ]);
    expect(Object.values(MOTIVO_PUBLICACAO_BLOQUEADA)).toHaveLength(60);
  });

  it('2 — ⛔ NEAR-MISS: `imposto-incompleto` NÃO é membro, e `estoque-abaixo-do-minimo` É', () => {
    // As duas metades da mesma regra — um membro só existe se algo o produz.
    //
    // `imposto-incompleto` saiu porque Lucas escolheu o braço OMITIR (Q2): um
    // bloco `tax_info` incompleto é deixado FORA do corpo e registrado em
    // `taxInfoOmitido`, então nada consegue recusar uma publicação por ele.
    // `estoque-abaixo-do-minimo` entrou pelo caminho oposto: a sandbox recusou
    // um create com estoque abaixo do `stock_limit.min_limit` da loja, então há
    // um produtor real (a montagem) para ele.
    const valores: readonly string[] = Object.values(MOTIVO_PUBLICACAO_BLOQUEADA);
    expect(valores).not.toContain('imposto-incompleto');
    expect(valores).toContain('estoque-abaixo-do-minimo');

    const doProblema: readonly string[] = Object.values(MOTIVO_PROBLEMA_PUBLICACAO);
    expect(doProblema).not.toContain('imposto-incompleto');
  });

  it('3 — todo slug é kebab-case ASCII minúsculo', () => {
    // O slug viaja em JSON, vira chave de agrupamento e aparece numa URL de
    // filtro: acento, espaço, maiúscula e `_` estão todos fora.
    for (const slug of Object.values(MOTIVO_PROBLEMA_PUBLICACAO)) {
      expect(slug, slug).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
    }
  });

  it('4 — as CHAVES do const casam com os slugs em camelCase', () => {
    // O `as const satisfies` já garante o TIPO dos valores; isto garante que a
    // chave que o código escreve (`MOTIVO_PUBLICACAO_BLOQUEADA.semPeso`) e o
    // slug que o Firestore guarda (`sem-peso`) não possam divergir em silêncio.
    for (const [chave, slug] of Object.entries(MOTIVO_PROBLEMA_PUBLICACAO)) {
      const emCamel = slug.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
      expect(chave, slug).toBe(emCamel);
    }
  });
});

describe('MOTIVO_PROBLEMA_PUBLICACAO', () => {
  it('5 — o vocabulário de problema é o bloqueado MAIS exatamente catorze slugs de wire', () => {
    // O passo 18 acrescentou os dois de `size_chart_info`: o modelo que a Shopee
    // recusou e a foto da tabela que ela recusou (ou cujo upload falhou). O passo
    // 19 acrescentou as sete recusas de KIT NATIVO, cujo único produtor é
    // `kits/recusaKit.ts` (`preco-fora-da-faixa`, a oitava linha daquela tabela,
    // já era membro BLOQUEADO). O #1911 (P5, D15) acrescentou o anúncio
    // SEMELHANTE que a Shopee recusou (`error_repeated_mtsku`, uma linha de
    // `problemasPublicacao.ts`).
    expect([...Object.values(MOTIVO_PROBLEMA_PUBLICACAO)].sort()).toEqual(
      [
        ...Object.values(MOTIVO_PUBLICACAO_BLOQUEADA),
        'bloqueado-por-promocao',
        'imposto-recusado',
        'tabela-de-medidas-recusada',
        'tabela-de-medidas-foto-recusada',
        'operacao-invalida-para-kit',
        'instabilidade-shopee',
        'imagem-de-kit-desligada',
        'kit-inexistente',
        'kit-bloqueado-pela-shopee',
        'faixa-de-componentes',
        'kit-principal-duplicado',
        'anuncio-semelhante-existente',
        // A publicação pausou o anúncio para recriar as variações e falhou depois.
        'anuncio-pausado',
        'desconhecido',
      ].sort(),
    );
    expect(Object.values(MOTIVO_PROBLEMA_PUBLICACAO)).toHaveLength(74);
  });

  it('6 — ⛔ NEAR-MISS: os catorze slugs de WIRE não pertencem ao vocabulário BLOQUEADO', () => {
    // O publisher nunca RECUSA por um deles: nenhum é uma decisão tomada lendo
    // o produto. Se escorregassem para o conjunto bloqueado, um
    // `ShopeePublishBlockedError` passaria a poder dizer "bloqueado por
    // promoção" sem que uma única chamada tivesse sido feita.
    // ⚠️ Os dois da tabela de medidas idem: um `avisoObrigatoria` é um AVISO
    // (nunca um bloqueio), e o BLOQUEADO só cresceu pelas 19 recusas de kit do
    // passo 19 (pela rede de segurança da recriação, PR 6, e pelas cinco do
    // despacho, PR 7), pelas duas de rascunho do despacho (#1911, P1), pela da
    // marca não escolhida do rascunho (#1911, P3), pelas quatro da criação
    // incerta (#1911, P5), pelas três da primeira criação (#1911, P5b), pela
    // da expectativa sem criação incerta (#1911, revisão do lote B, round 4),
    // pela da logística não confirmada (#2015, Lucas D2) e pela da logística sem
    // valor gravado (#2099, CPY-4) — 60 membros.
    // ⚠️ E os sete de KIT (passo 19) também: cada um é uma frase da Shopee
    // classificada DEPOIS de uma escrita, nunca algo lido no produto. O anúncio
    // SEMELHANTE (#1911, P5) idem: é a RESPOSTA de um `add_item`/`update_item`.
    const bloqueados: readonly string[] = Object.values(MOTIVO_PUBLICACAO_BLOQUEADA);
    expect(bloqueados).not.toContain('bloqueado-por-promocao');
    expect(bloqueados).not.toContain('imposto-recusado');
    expect(bloqueados).not.toContain('tabela-de-medidas-recusada');
    expect(bloqueados).not.toContain('tabela-de-medidas-foto-recusada');
    expect(bloqueados).not.toContain('anuncio-semelhante-existente');
    expect(bloqueados).not.toContain('anuncio-pausado');
    expect(bloqueados).not.toContain('desconhecido');
    for (const slug of [
      'operacao-invalida-para-kit',
      'instabilidade-shopee',
      'imagem-de-kit-desligada',
      'kit-inexistente',
      'kit-bloqueado-pela-shopee',
      'faixa-de-componentes',
      'kit-principal-duplicado',
    ]) {
      expect(bloqueados, slug).not.toContain(slug);
    }
    expect(bloqueados).toHaveLength(60);
  });

  it('6b — ⛔ NEAR-MISS: as 19 recusas de KIT do núcleo SÃO bloqueio, e as 7 de wire do kit NÃO', () => {
    // As duas famílias do passo 19 caem em lados OPOSTOS da mesma fronteira, e
    // por isso a fronteira é o que se testa: a do núcleo (`kits/planoKit.ts`) é
    // decidida LENDO o produto, os vínculos e a busca de SKU antes de qualquer
    // escrita; a do classificador (`kits/recusaKit.ts`) é uma frase da Shopee
    // lida DEPOIS de uma escrita. Trocar uma de lado faria um
    // `ShopeePublishBlockedError` dizer "a Shopee recusou" sem chamada nenhuma —
    // ou um bloqueio de leitura sumir do vocabulário que a rota aceita.
    const bloqueados: readonly string[] = Object.values(MOTIVO_PUBLICACAO_BLOQUEADA);
    for (const slug of RECUSAS_DE_KIT_DO_NUCLEO) expect(bloqueados, slug).toContain(slug);
    for (const chave of CHAVES_DAS_RECUSAS_DE_KIT) {
      expect(bloqueados, chave).not.toContain(MOTIVO_PROBLEMA_PUBLICACAO[chave]);
    }
    // Disjuntas entre si — nenhum slug de kit vive nos dois lados.
    const doWire = new Set<string>(
      CHAVES_DAS_RECUSAS_DE_KIT.map((c) => MOTIVO_PROBLEMA_PUBLICACAO[c]),
    );
    expect(RECUSAS_DE_KIT_DO_NUCLEO.filter((s) => doWire.has(s))).toEqual([]);
  });
});

describe('ETAPA_PUBLICACAO', () => {
  it('7 — as etapas são EXATAMENTE estas quinze, na grafia da ordem do `aplicar`', () => {
    // Também PERSISTIDA (`falhaPublicacao.etapa`), e a única coisa que responde
    // "o que existe no canal agora". As sete primeiras são nomes de operação da
    // Shopee em `snake_case` porque é assim que o log e a doc as chamam; as três
    // seguintes são passos nossos e ficam em pt-BR. As três ÚLTIMAS são do kit
    // nativo (passo 19), de novo nomes de operação da Shopee: o create, a
    // republicação e a exclusão do kit antigo de uma recriação.
    expect([...Object.values(ETAPA_PUBLICACAO)]).toEqual([
      'fotos',
      'add_item',
      'update_item',
      'init_tier_variation',
      'update_tier_variation',
      'add_model',
      'update_model',
      'get_model_list',
      'relistagem',
      'leitura-de-volta',
      // Recriar variações com uma sem estoque: o anúncio pausa antes, e o
      // estoque real vai depois.
      'pausa',
      'update_stock',
      'add_kit_item',
      'update_kit_item',
      'delete_item',
    ]);
  });

  it('7b — as três etapas de kit são o ÚLTIMO segmento do caminho da operação no pacote', () => {
    // `publicarAnuncio.ts` atribui uma falha à etapa pelo último segmento do
    // `err.path` (`etapaDaFalha`), então uma etapa de kit grafada diferente do
    // caminho real nunca seria reconhecida. Os caminhos vêm do PACOTE — nenhum
    // é redigitado aqui.
    const ultimo = (caminho: string): string => caminho.split('/').at(-1) ?? '';
    expect(ETAPA_PUBLICACAO.addKitItem).toBe(ultimo(SHOPEE_ADD_KIT_ITEM_PATH));
    expect(ETAPA_PUBLICACAO.updateKitItem).toBe(ultimo(SHOPEE_UPDATE_KIT_ITEM_PATH));
    expect(ETAPA_PUBLICACAO.deleteItem).toBe(ultimo(SHOPEE_DELETE_ITEM_PATH));
    // E o cabeçalho as escreve como qualquer outra etapa.
    expect(cabecalhoDaRecusa(ETAPA_PUBLICACAO.addKitItem, 'product.error_busi', true)).toBe(
      'Publicação recusada pela Shopee em add_kit_item (product.error_busi)',
    );
    expect(cabecalhoDaRecusa(ETAPA_PUBLICACAO.updateKitItem, '', true)).toBe(
      'Publicação recusada pela Shopee em update_kit_item',
    );
  });
});

describe('limitarMensagemProblema', () => {
  it('8 — PAR: uma mensagem de 500 caracteres passa INTACTA', () => {
    const noLimite = 'a'.repeat(MAX_MENSAGEM_PROBLEMA);
    expect(limitarMensagemProblema(noLimite)).toBe(noLimite);
    expect(limitarMensagemProblema(noLimite)).toHaveLength(MAX_MENSAGEM_PROBLEMA);
    expect(limitarMensagemProblema('')).toBe('');
  });

  it('9 — ⛔ NEAR-MISS: uma de 501 é CORTADA, e o resultado nunca passa do teto', () => {
    // O par que dá sentido ao teste 8. Um corte em 501 (ou um `…` acrescentado
    // DEPOIS do fatiamento, como faz o `safeJson` do respond.ts) devolveria 501
    // caracteres — e o teto deixaria de ser um teto justo onde o documento do
    // link guarda o valor.
    const umAMais = 'a'.repeat(MAX_MENSAGEM_PROBLEMA + 1);
    const cortada = limitarMensagemProblema(umAMais);

    expect(cortada).not.toBe(umAMais);
    expect(cortada).toHaveLength(MAX_MENSAGEM_PROBLEMA);
    expect(cortada.endsWith('…')).toBe(true);
    expect(cortada.slice(0, MAX_MENSAGEM_PROBLEMA - 1)).toBe(
      umAMais.slice(0, MAX_MENSAGEM_PROBLEMA - 1),
    );
  });

  it('10 — o teto vale por CONSTRUÇÃO nas duas classes, não por lembrança do produtor', () => {
    // O ponto inteiro de normalizar no construtor: um produtor que esqueça o
    // corte não consegue persistir uma prosa de 4 KB da Shopee em
    // `falhaPublicacao.problemas[]` nem devolvê-la num corpo 422.
    const enorme = 'x'.repeat(4096);

    const bloq = bloqueado([problemaDeBloqueio(MOTIVO_PUBLICACAO_BLOQUEADA.semNome, null, enorme)]);
    expect(bloq.problemas[0]?.mensagem).toHaveLength(MAX_MENSAGEM_PROBLEMA);

    const rej = recusado([{ campo: null, motivo: 'desconhecido', mensagem: enorme }]);
    expect(rej.problemas[0]?.mensagem).toHaveLength(MAX_MENSAGEM_PROBLEMA);

    // ⛔ NEAR-MISS: o `campo` e o `motivo` atravessam INTACTOS — a normalização
    // toca uma chave só.
    expect(rej.problemas[0]?.motivo).toBe('desconhecido');
    expect(bloq.problemas[0]?.campo).toBeNull();
  });
});

describe('ShopeePublishBlockedError', () => {
  it('11 — é um ShopeeError e um Error, e se anuncia pelo `name`', () => {
    const err = bloqueado();
    expect(err).toBeInstanceOf(ShopeeError);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('ShopeePublishBlockedError');
  });

  it('12 — o `motivo` é o do PRIMEIRO problema, nunca o do último', () => {
    // Os produtores acrescentam na ordem em que checam, então o primeiro é o
    // que o leitor deve ver. Pegar o último reportaria como causa a checagem que
    // por acaso rodou por último — e os dois passam por qualquer teste que só
    // pergunte "o motivo é um membro do vocabulário?".
    const err = bloqueado([
      problemaDeBloqueio(MOTIVO_PUBLICACAO_BLOQUEADA.semPeso, 'weight'),
      problemaDeBloqueio(MOTIVO_PUBLICACAO_BLOQUEADA.semDimensoes, 'dimension'),
      problemaDeBloqueio(MOTIVO_PUBLICACAO_BLOQUEADA.semGtin, 'gtin_code'),
    ]);

    expect(err.motivo).toBe('sem-peso');
    expect(err.motivo).not.toBe('sem-gtin');
    expect(err.message).toContain('sem-peso');
    expect(err.message).not.toContain('sem-gtin');
  });

  it('13 — `itemId` é null numa PRIMEIRA publicação e `produtoId` nunca é vazio', () => {
    // A diferença inteira entre as duas direções: importar sempre tem um
    // `item_id`, publicar pela primeira vez não tem nenhum. Por isso a classe se
    // identifica pelo `produtoId`.
    const primeira = bloqueado();
    expect(primeira.itemId).toBeNull();
    expect(primeira.produtoId).toBe(PRODUTO_ID);
    expect(primeira.message).toBe(
      'Publicação bloqueada (sem-peso) no produto prod-fixture-1: 1 problema',
    );

    const republicacao = bloqueado(
      [
        problemaDeBloqueio(MOTIVO_PUBLICACAO_BLOQUEADA.listagemRemovida),
        problemaDeBloqueio(MOTIVO_PUBLICACAO_BLOQUEADA.semFotos),
      ],
      ITEM_ID,
    );
    expect(republicacao.itemId).toBe(ITEM_ID);
    expect(republicacao.message).toBe(
      'Publicação bloqueada (listagem-removida) no produto prod-fixture-1 (item 2500139861): 2 problemas',
    );
  });

  it('14 — a `message` não carrega a prosa de NENHUM problema', () => {
    // #1015. A mensagem vai para o log (`logErrorResponse` imprime `err.message`)
    // e para o corpo 422. `problemas[].mensagem` pode conter a prosa da própria
    // Shopee quando o classificador não soube nomear um campo — e essa prosa não
    // pode vazar para uma linha de log por tabela.
    const err = bloqueado([
      problemaDeBloqueio(
        MOTIVO_PUBLICACAO_BLOQUEADA.atributoObrigatorio,
        'attribute_list',
        'PROSA-DA-SHOPEE-QUE-NAO-PODE-VAZAR',
      ),
    ]);
    expect(err.message).not.toContain('PROSA-DA-SHOPEE-QUE-NAO-PODE-VAZAR');
    expect(err.problemas[0]?.mensagem).toBe('PROSA-DA-SHOPEE-QUE-NAO-PODE-VAZAR');
  });

  it('15 — ⛔ NEAR-MISS: NÃO é contida por conta, embora estenda ShopeeError', () => {
    // A célula decisiva, e ela vale MAIS aqui que na importação: uma publicação
    // em massa (passo futuro) tem de conter a recusa POR PRODUTO, não deixar um
    // produto bloqueado abortar o tick da conta inteira. `erroContidoPorConta`
    // nomeia CLASSES e nunca a base, então herdar de `ShopeeError` não muda isso
    // — e se alguém trocar a lista por um `instanceof ShopeeError`, é aqui que
    // fica vermelho.
    expect(bloqueado()).toBeInstanceOf(ShopeeError);
    expect(recusado()).toBeInstanceOf(ShopeeError);
    expect(erroContidoPorConta(bloqueado())).toBe(false);
    expect(erroContidoPorConta(recusado())).toBe(false);

    // ⛔ O par que dá sentido: uma classe que ESTÁ na lista continua contida, de
    // propósito. Sem esta linha as duas asserções acima passariam mesmo com a
    // contenção desligada para todo mundo.
    expect(
      erroContidoPorConta(
        new ShopeeApiError('recusou', {
          code: 'product.error_param',
          kind: SHOPEE_ERROR_KIND.other,
          httpStatus: 200,
          path: '/api/v2/product/add_item',
        }),
      ),
    ).toBe(true);
  });

  it('16 — as duas classes são reconhecidas por `isShopeeError`, para o braço 422', () => {
    // O catch da rota rethrowa tudo que a guarda recusar (regra 6), então sem
    // isto um produto bloqueado viraria 500 em vez de 422.
    expect(isShopeeError(bloqueado())).toBe(true);
    expect(isShopeeError(recusado())).toBe(true);
  });

  it('17 — `temProblemaDeBloqueio` é o que transforma a lista coletada no argumento', () => {
    // A guarda existe porque o `motivo` É o do primeiro problema: uma lista
    // vazia não teria resposta, e inventar um membro de fallback seria criar um
    // slug que nada legítimo produz.
    const vazia: readonly ProblemaDeBloqueio[] = [];
    expect(temProblemaDeBloqueio(vazia)).toBe(false);

    const coletada: readonly ProblemaDeBloqueio[] = [
      problemaDeBloqueio(MOTIVO_PUBLICACAO_BLOQUEADA.produtoEKit),
    ];
    expect(temProblemaDeBloqueio(coletada)).toBe(true);
    if (temProblemaDeBloqueio(coletada)) {
      expect(
        new ShopeePublishBlockedError({ produtoId: PRODUTO_ID, itemId: null, problemas: coletada })
          .motivo,
      ).toBe('produto-e-kit');
    }
  });
});

describe('ShopeePublishRejectedError', () => {
  it('18 — é um ShopeeError, carrega a etapa e se anuncia pelo `name`', () => {
    const err = new ShopeePublishRejectedError({
      etapa: ETAPA_PUBLICACAO.initTierVariation,
      shopeeCode: 'product.error_param',
      produtoId: PRODUTO_ID,
      itemId: ITEM_ID,
      problemas: [{ campo: 'tier_variation', motivo: 'opcoes-demais', mensagem: 'mecanismo' }],
    });

    expect(err).toBeInstanceOf(ShopeeError);
    expect(err.name).toBe('ShopeePublishRejectedError');
    expect(err.etapa).toBe('init_tier_variation');
    expect(err.itemId).toBe(ITEM_ID);
    expect(err.message).toBe(
      'Publicação recusada pela Shopee em init_tier_variation (product.error_param) ' +
        'no produto prod-fixture-1 (item 2500139861): 1 problema',
    );
  });

  it('19 — o `shopeeCode` fica VERBATIM: o prefixo de módulo sobrevive', () => {
    // O `product.` é real no fio (a sandbox devolveu `product.error_param` em
    // 2026-09-17). A forma sem prefixo existe só para CLASSIFICAR; guardá-la
    // aqui jogaria fora qual módulo recusou — e dois módulos usam o mesmo
    // sufixo, então o prefixo é a única coisa que diz qual lista de erros ler.
    expect(recusado([], 'product.error_param').shopeeCode).toBe('product.error_param');
    expect(recusado([], 'error_param').shopeeCode).toBe('error_param');
    expect(recusado([], 'product.error_param').shopeeCode).not.toBe('error_param');
  });

  it('20 — uma lista de problemas VAZIA é legítima aqui (e impossível na gêmea)', () => {
    // Uma recusa de fio que o classificador não soube atribuir a campo nenhum
    // ainda precisa chegar com a etapa e o código. Inventar uma entrada
    // `desconhecido` só para encher a lista colocaria prosa do provedor onde o
    // leitor espera um mecanismo. A gêmea pré-escrita é o contrário: sem pelo
    // menos um problema ela não teria `motivo`, e o TIPO do argumento
    // (`readonly [ProblemaDeBloqueio, ...]`) recusa a lista vazia em compilação.
    const err = recusado([]);
    expect(err.problemas).toEqual([]);
    expect(err.message).toContain('0 problemas');
  });

  it('20b — sem código da Shopee, o cabeçalho NÃO leva um "()" vazio (passo 18: a foto da tabela)', () => {
    const semCodigo = new ShopeePublishRejectedError({
      etapa: ETAPA_PUBLICACAO.fotos,
      shopeeCode: '',
      produtoId: PRODUTO_ID,
      itemId: null,
      problemas: [],
    });
    expect(semCodigo.message).toBe(
      'Publicação recusada pela Shopee em fotos no produto prod-fixture-1: 0 problemas',
    );
    expect(semCodigo.message).not.toContain('()');
    // O padrão é "a Shopee recusou" — todo produtor fora a foto da tabela.
    expect(semCodigo.recusadaPelaShopee).toBe(true);
    // ⚠️ QUASE-PAR: com código, os parênteses voltam — verbatim.
    expect(recusado([], 'product.error_busi').message).toContain(
      'em add_item (product.error_busi) ',
    );
  });

  it('20c — uma foto que a Shopee NUNCA viu: "interrompida", nunca "recusada pela Shopee"', () => {
    const err = new ShopeePublishRejectedError({
      etapa: ETAPA_PUBLICACAO.fotos,
      shopeeCode: '',
      produtoId: PRODUTO_ID,
      itemId: ITEM_ID,
      problemas: [
        {
          campo: 'size_chart_info',
          motivo: MOTIVO_PROBLEMA_PUBLICACAO.tabelaDeMedidasFotoRecusada,
          mensagem: 'mecanismo',
        },
      ],
      recusadaPelaShopee: false,
    });
    expect(err.recusadaPelaShopee).toBe(false);
    expect(err.message).toBe(
      'Publicação interrompida em fotos no produto prod-fixture-1 (item 2500139861): 1 problema',
    );
    expect(err.message).not.toContain('Shopee');
    // A CLI e a classe dizem a MESMA coisa: uma função só.
    expect(cabecalhoDaRecusa(err.etapa, err.shopeeCode, err.recusadaPelaShopee)).toBe(
      'Publicação interrompida em fotos',
    );
    expect(cabecalhoDaRecusa(ETAPA_PUBLICACAO.addItem, 'product.error_param', true)).toBe(
      'Publicação recusada pela Shopee em add_item (product.error_param)',
    );
  });
});

describe('constantesAnuncio', () => {
  it('21 — o módulo exporta EXATAMENTE as dez constantes que o wire não enuncia', () => {
    expect(Object.keys(constantes).sort()).toEqual([
      'CANAL_SEM_PRE_ORDER',
      'ESPERA_APOS_ADD_ITEM_MS',
      'FRASE_TAX_INFO_INCOMPLETO',
      'MAX_MENSAGEM_PROBLEMA',
      'MAX_PAGINAS_MARCAS',
      'MEASURE_UNIT_SHOPEE',
      'POLITICA_TAX_INFO',
      'RELIST_PRIMEIRO',
      'SEM_CEST_SHOPEE',
      'SEM_NCM_SHOPEE',
    ]);
  });

  it('22 — ⛔ NENHUMA constante `SHOPEE_*`: todo limite do FIO mora no pacote', () => {
    // A propriedade medida no TEXTO, porque o que se quer pegar é uma cópia
    // local de um limite documentado — e uma cópia compila, passa nos testes e
    // só diverge meses depois. `SHOPEE_TIER_MAX_OPTIONS` já foi 20, 50 e 100, e
    // cada troca foi UM literal no pacote; uma cópia aqui teria mantido o 20 vivo
    // com um comentário dizendo que os dois concordam.
    const fonte = readFileSync(
      fileURLToPath(new URL('./constantesAnuncio.ts', import.meta.url)),
      'utf8',
    );
    expect(fonte.includes('export const SHOPEE_')).toBe(false);
  });

  it('23 — RELIST_PRIMEIRO é `unlist`, e o tipo continua largo o bastante para o fallback', () => {
    // A anotação de união é carregada: estreitar para `'unlist'` faria o TS
    // podar o braço de fallback como código morto — e o fallback
    // (`update_item {item_status: NORMAL}`) é justamente o caminho NÃO medido,
    // o do UNLIST pré-lançamento da própria Shopee.
    expect(constantes.RELIST_PRIMEIRO).toBe('unlist');
    // A asserção de LARGURA, e ela é de compilação: estreitar a anotação para
    // `'unlist'` faz esta linha falhar no `tsc`, não aqui.
    const fallback: typeof constantes.RELIST_PRIMEIRO = 'update_item';
    expect(fallback).toBe('update_item');
    expect(constantes.ESPERA_APOS_ADD_ITEM_MS).toBe(5_000);
    expect(constantes.MEASURE_UNIT_SHOPEE).toBe('UN');
    expect(constantes.FRASE_TAX_INFO_INCOMPLETO).toBe(
      'all BR tax field should be empty or be filled at same time',
    );
  });
});

/* -------------------------------------------------------------------------- */
/*  O7 — todo membro do vocabulário tem um PRODUTOR                            */
/* -------------------------------------------------------------------------- */

/**
 * A lição do `kit-nao-importado` mecanizada: um motivo declarado que ninguém
 * produz é uma promessa que a UI renderiza e o código nunca cumpre — e ele
 * compila, passa em todo teste de pareamento chave↔slug e só aparece quando um
 * operador pergunta por que aquele veredicto nunca sai.
 *
 * O universo lido é TEXTO CRU: todo `*.ts` não-teste desta pasta, todo `*.ts`
 * não-teste de `../kits/` (passo 19: o classificador de recusas de kit, e depois
 * o núcleo do kit, produzem membros destes vocabulários de LÁ — sem esta pasta
 * o teste ficaria vermelho por um membro que tem produtor, ou, pior, verde só
 * porque outra menção o cobria) mais os três roteiros da etapa 11. Texto cru
 * porque o que se quer pegar é um membro sem nenhuma menção — um `import` não o
 * mostraria, e uma checagem de tipo menos ainda.
 */
const RAIZ_ANUNCIOS = new URL('./', import.meta.url);
const RAIZ_KITS = new URL('../kits/', import.meta.url);

const ROTAS_DA_ETAPA_11 = [
  '../../../app/api/marketplace/shopee/publicar/route.ts',
  '../../../app/api/marketplace/shopee/anuncio-status/route.ts',
  '../../../app/api/marketplace/shopee/reverificar-anuncio/route.ts',
] as const;

/** As fontes de `../kits/`, chaveadas por `../kits/<nome>` — nunca pelo nome nu. */
function fontesDosKits(): Map<string, string> {
  const fontes = new Map<string, string>();
  for (const nome of readdirSync(RAIZ_KITS)) {
    if (!nome.endsWith('.ts') || nome.endsWith('.test.ts')) continue;
    fontes.set(`../kits/${nome}`, readFileSync(new URL(nome, RAIZ_KITS), 'utf8'));
  }
  return fontes;
}

function fontesQuePodemProduzir(excluir: readonly string[]): Map<string, string> {
  const fontes = new Map<string, string>();
  for (const nome of readdirSync(RAIZ_ANUNCIOS)) {
    if (!nome.endsWith('.ts') || nome.endsWith('.test.ts')) continue;
    if (excluir.includes(nome)) continue;
    fontes.set(nome, readFileSync(new URL(nome, RAIZ_ANUNCIOS), 'utf8'));
  }
  for (const [chave, fonte] of fontesDosKits()) {
    if (excluir.includes(chave)) continue;
    fontes.set(chave, fonte);
  }
  for (const rel of ROTAS_DA_ETAPA_11) {
    fontes.set(rel, readFileSync(new URL(rel, RAIZ_ANUNCIOS), 'utf8'));
  }
  return fontes;
}

/**
 * As sete recusas de KIT NATIVO (passo 19) — chaves de
 * `MOTIVO_PROBLEMA_PUBLICACAO`, cujo único produtor é `kits/recusaKit.ts`.
 */
const CHAVES_DAS_RECUSAS_DE_KIT = [
  'operacaoInvalidaParaKit',
  'instabilidadeShopee',
  'imagemDeKitDesligada',
  'kitInexistente',
  'kitBloqueadoPelaShopee',
  'faixaDeComponentes',
  'kitPrincipalDuplicado',
] as const satisfies readonly (keyof typeof MOTIVO_PROBLEMA_PUBLICACAO)[];

/**
 * A ÚNICA grafia que conta como produtor de uma recusa de kit: a constante.
 * ⚠️ Nunca o slug entre aspas — uma união de TIPOS soletra os slugs entre aspas
 * e não produz nada (S3F-06).
 */
function produzPelaConstante(fonte: string, chave: string): boolean {
  return fonte.includes(`MOTIVO_PROBLEMA_PUBLICACAO.${chave}`);
}

describe('O7 — todo membro do vocabulário tem um produtor fora de errosPublicacao.ts', () => {
  it('os 60 motivos de bloqueio: cada um é escrito por ALGUM outro arquivo', () => {
    // O arquivo que DECLARA está fora do universo, senão a asserção seria
    // vácua: a própria união de tipos soletra os 60 slugs.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    // Uma âncora: se a leitura da pasta falhar, o teste passa sozinho.
    expect(fontes.size).toBeGreaterThan(10);
    expect(fontes.has('../../../app/api/marketplace/shopee/publicar/route.ts')).toBe(true);

    const orfaos: string[] = [];
    for (const [chave, slug] of Object.entries(MOTIVO_PUBLICACAO_BLOQUEADA)) {
      const grafias = [`'${slug}'`, `"${slug}"`, `MOTIVO_PUBLICACAO_BLOQUEADA.${chave}`];
      const temProdutor = [...fontes.values()].some((fonte) =>
        grafias.some((g) => fonte.includes(g)),
      );
      if (!temProdutor) orfaos.push(`${chave} (${slug})`);
    }

    expect(orfaos, 'motivos declarados que NINGUÉM produz').toEqual([]);
    expect(Object.keys(MOTIVO_PUBLICACAO_BLOQUEADA)).toHaveLength(60);
  });

  it('a recusa da LOGÍSTICA NÃO CONFIRMADA (#2015, Lucas D2): o produtor é `logisticaPublicacao.ts`, pela CONSTANTE — e só ele', () => {
    // `logistica-nao-confirmada` tem UM produtor: o construtor de canais, o
    // único que sabe se a lista armazenada é confiável e se o valor que faltou
    // estava nela. A âncora é o ARQUIVO (uma menção em qualquer outro módulo
    // manteria o membro "produzido" depois de o construtor perder a linha que
    // recusa), e a grafia é a da constante.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    const logistica = fontes.get('logisticaPublicacao.ts');
    expect(logistica, 'logisticaPublicacao.ts fora do universo de O7').toBeDefined();
    const fonte = logistica ?? '';
    expect(fonte).toContain('MOTIVO_PUBLICACAO_BLOQUEADA.logisticaNaoConfirmada');
    const slug = MOTIVO_PUBLICACAO_BLOQUEADA.logisticaNaoConfirmada;
    expect(fonte.includes(`'${slug}'`) || fonte.includes(`"${slug}"`)).toBe(false);
    // ⛔ QUASE-PAR: nenhum OUTRO arquivo a produz — o plano do item e o do kit
    // passam a confiança e o anúncio a importar, e RELAIAM o que o construtor
    // decide (uma segunda cópia da decisão é o cheiro do #1369).
    for (const [nome, outra] of fontes) {
      if (nome === 'logisticaPublicacao.ts') continue;
      const produz =
        outra.includes('MOTIVO_PUBLICACAO_BLOQUEADA.logisticaNaoConfirmada') ||
        outra.includes('MOTIVO_PROBLEMA_PUBLICACAO.logisticaNaoConfirmada') ||
        outra.includes(`'${slug}'`) ||
        outra.includes(`"${slug}"`);
      expect(produz, `${nome} produz ${slug}`).toBe(false);
    }
  });

  it('a recusa da LOGÍSTICA SEM VALOR GRAVADO (#2099, CPY-4): o produtor é `logisticaPublicacao.ts`, pela CONSTANTE — e só ele', () => {
    // `logistica-sem-valor-gravado` tem o MESMO produtor único que a sua irmã
    // do #2015: só o construtor de canais sabe se a lista é confiável, se há
    // anúncio a importar e se ALGUMA entrada do canal guarda o valor legível.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    const logistica = fontes.get('logisticaPublicacao.ts');
    expect(logistica, 'logisticaPublicacao.ts fora do universo de O7').toBeDefined();
    const fonte = logistica ?? '';
    expect(fonte).toContain('MOTIVO_PUBLICACAO_BLOQUEADA.logisticaSemValorGravado');
    const slug = MOTIVO_PUBLICACAO_BLOQUEADA.logisticaSemValorGravado;
    expect(fonte.includes(`'${slug}'`) || fonte.includes(`"${slug}"`)).toBe(false);
    // ⛔ QUASE-PAR: nenhum OUTRO arquivo a produz — o plano do item e o do kit
    // RELAIAM o que o construtor decide (uma segunda cópia é o cheiro do #1369).
    for (const [nome, outra] of fontes) {
      if (nome === 'logisticaPublicacao.ts') continue;
      const produz =
        outra.includes('MOTIVO_PUBLICACAO_BLOQUEADA.logisticaSemValorGravado') ||
        outra.includes('MOTIVO_PROBLEMA_PUBLICACAO.logisticaSemValorGravado') ||
        outra.includes(`'${slug}'`) ||
        outra.includes(`"${slug}"`);
      expect(produz, `${nome} produz ${slug}`).toBe(false);
    }
  });

  it('as 7 recusas do DESPACHO (PR 7 + #1911): o produtor é `kits/armaDePublicacao.ts`, pela CONSTANTE', () => {
    // Elas entram JUNTO do despacho (lente 8): um membro sem produtor no PR
    // dele seria uma promessa que nada cumpre. A âncora é o ARQUIVO — uma menção
    // em outro módulo de `kits/` manteria o membro "produzido" depois de o
    // despacho perder a linha que recusa — e a grafia é a da constante.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    const despacho = fontes.get('../kits/armaDePublicacao.ts');
    expect(despacho, 'kits/armaDePublicacao.ts fora do universo de O7').toBeDefined();
    const fonte = despacho ?? '';
    const semProdutor = CHAVES_DO_DESPACHO.filter(
      (chave) => !fonte.includes(`MOTIVO_PUBLICACAO_BLOQUEADA.${chave}`),
    );
    expect(semProdutor, 'recusas do despacho que ele não produz').toEqual([]);
    const aspas = CHAVES_DO_DESPACHO.map((c) => MOTIVO_PUBLICACAO_BLOQUEADA[c]).filter(
      (slug) => fonte.includes(`'${slug}'`) || fonte.includes(`"${slug}"`),
    );
    expect(aspas, 'slugs do despacho soletrados entre aspas').toEqual([]);
    // ⛔ QUASE-PAR: nenhum OUTRO arquivo as produz — elas existem só porque o
    // despacho escolhe um braço; o núcleo do kit e o passo 11 nunca as veem.
    for (const [nome, outra] of fontes) {
      if (nome === '../kits/armaDePublicacao.ts') continue;
      for (const chave of CHAVES_DO_DESPACHO) {
        const slug = MOTIVO_PUBLICACAO_BLOQUEADA[chave];
        const produz =
          outra.includes(`MOTIVO_PUBLICACAO_BLOQUEADA.${chave}`) ||
          outra.includes(`'${slug}'`) ||
          outra.includes(`"${slug}"`);
        expect(produz, `${nome} produz ${slug}`).toBe(false);
      }
    }
  });

  it('a recusa da RECRIAÇÃO (PR 6): o produtor é `kits/recriarKit.ts`, pela CONSTANTE', () => {
    // `recriacao-sem-diferenca` é a rede de segurança do `--recriar` (R-m) e
    // tem UM produtor. A âncora é o ARQUIVO (sem ela, uma menção em qualquer
    // outro módulo de `kits/` manteria o membro "produzido" depois de o
    // aplicador perder a linha que recusa), e a grafia é a da constante.
    const recriar = fontesQuePodemProduzir(['errosPublicacao.ts']).get('../kits/recriarKit.ts');
    expect(recriar, 'kits/recriarKit.ts fora do universo de O7').toBeDefined();
    const fonte = recriar ?? '';
    expect(fonte).toContain('MOTIVO_PUBLICACAO_BLOQUEADA.recriacaoSemDiferenca');
    const slug = MOTIVO_PUBLICACAO_BLOQUEADA.recriacaoSemDiferenca;
    expect(fonte.includes(`'${slug}'`) || fonte.includes(`"${slug}"`)).toBe(false);
    // ⛔ QUASE-PAR: o planejador do núcleo NÃO a produz — ela só existe no
    // braço que recria, depois do veredito da busca.
    const plano = fontesQuePodemProduzir(['errosPublicacao.ts']).get('../kits/planoKit.ts') ?? '';
    expect(plano).not.toContain('recriacaoSemDiferenca');
  });

  it('a recusa da MARCA do rascunho (#1911, P3): o produtor é `montagemAnuncio.ts`, pela CONSTANTE — e só ele', () => {
    // `marca-nao-escolhida` tem UM produtor: a montagem, que lê o
    // `marcaNaoEscolhida` da projeção. A âncora é o ARQUIVO (uma menção em
    // qualquer outro módulo manteria o membro "produzido" depois de a montagem
    // perder a linha que recusa), e a grafia é a da constante.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    const montagem = fontes.get('montagemAnuncio.ts');
    expect(montagem, 'montagemAnuncio.ts fora do universo de O7').toBeDefined();
    const fonte = montagem ?? '';
    expect(fonte).toContain('MOTIVO_PUBLICACAO_BLOQUEADA.marcaNaoEscolhida');
    const slug = MOTIVO_PUBLICACAO_BLOQUEADA.marcaNaoEscolhida;
    expect(fonte.includes(`'${slug}'`) || fonte.includes(`"${slug}"`)).toBe(false);
    // ⛔ QUASE-PAR: nenhum OUTRO arquivo a produz — o publicador preenche o
    // booleano da projeção com o predicado de `@delfrance/schemas`, nunca recusa
    // por conta própria (uma segunda cópia da decisão é o cheiro do #1369).
    for (const [nome, outra] of fontes) {
      if (nome === 'montagemAnuncio.ts') continue;
      const produz =
        outra.includes('MOTIVO_PUBLICACAO_BLOQUEADA.marcaNaoEscolhida') ||
        outra.includes('MOTIVO_PROBLEMA_PUBLICACAO.marcaNaoEscolhida') ||
        outra.includes(`'${slug}'`) ||
        outra.includes(`"${slug}"`);
      expect(produz, `${nome} produz ${slug}`).toBe(false);
    }
  });

  it('as 5 recusas da CRIAÇÃO INCERTA (#1911, P5 + round 4): o produtor é `criacaoIncerta.ts`, pela CONSTANTE — e só ele', () => {
    // Um `add_item` incerto só é reenviado depois que a busca PROVA que ele não
    // criou nada; as quatro são o "não provou". A âncora é o ARQUIVO — uma
    // menção em qualquer outro módulo manteria o membro "produzido" depois de a
    // busca perder a linha que recusa (e o reenvio passaria a acontecer sem
    // prova) — e a grafia é a da constante.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    const criacao = fontes.get('criacaoIncerta.ts');
    expect(criacao, 'criacaoIncerta.ts fora do universo de O7').toBeDefined();
    const fonte = criacao ?? '';
    const semProdutor = CHAVES_DA_CRIACAO_INCERTA.filter(
      (chave) => !fonte.includes(`MOTIVO_PUBLICACAO_BLOQUEADA.${chave}`),
    );
    expect(semProdutor, 'recusas da criação incerta que a busca não produz').toEqual([]);
    // ⛔ Nenhum arquivo do universo — nem o produtor — soletra uma delas entre
    // aspas: uma união de TIPOS soletra slugs entre aspas e não produz nada.
    const aspas: string[] = [];
    for (const [nome, outra] of fontes) {
      for (const chave of CHAVES_DA_CRIACAO_INCERTA) {
        const slug = MOTIVO_PUBLICACAO_BLOQUEADA[chave];
        if (outra.includes(`'${slug}'`) || outra.includes(`"${slug}"`)) {
          aspas.push(`${nome}: ${slug}`);
        }
      }
    }
    expect(aspas, 'slugs da criação incerta soletrados entre aspas').toEqual([]);
    // ⛔ QUASE-PAR: nenhum OUTRO arquivo as produz pela constante — a decisão
    // "reenviar ou recusar" mora numa função só (uma segunda cópia é o cheiro
    // do #1369).
    for (const [nome, outra] of fontes) {
      if (nome === 'criacaoIncerta.ts') continue;
      for (const chave of CHAVES_DA_CRIACAO_INCERTA) {
        const produz =
          outra.includes(`MOTIVO_PUBLICACAO_BLOQUEADA.${chave}`) ||
          outra.includes(`MOTIVO_PROBLEMA_PUBLICACAO.${chave}`);
        expect(produz, `${nome} produz ${MOTIVO_PUBLICACAO_BLOQUEADA[chave]}`).toBe(false);
      }
    }
  });

  it('as 3 recusas da PRIMEIRA criação (#1911, P5b): o produtor é `criacaoIncerta.ts`, pela CONSTANTE — e só ele', () => {
    // A busca por SKU antes do PRIMEIRO `add_item` de um rascunho `livre`. A
    // âncora é o ARQUIVO (uma menção em outro módulo manteria o membro
    // "produzido" depois de a busca perder a linha que recusa — e o anúncio
    // duplicado voltaria sem ninguém notar), e a grafia é a da constante.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    const fonte = fontes.get('criacaoIncerta.ts') ?? '';
    expect(fonte, 'criacaoIncerta.ts fora do universo de O7').not.toBe('');
    const semProdutor = CHAVES_DO_ANUNCIO_EXISTENTE.filter(
      (chave) => !fonte.includes(`MOTIVO_PUBLICACAO_BLOQUEADA.${chave}`),
    );
    expect(semProdutor, 'recusas da primeira criação que a busca não produz').toEqual([]);
    // ⛔ Nenhum arquivo do universo — nem o produtor — soletra uma delas entre aspas.
    const aspas: string[] = [];
    for (const [nome, outra] of fontes) {
      for (const chave of CHAVES_DO_ANUNCIO_EXISTENTE) {
        const slug = MOTIVO_PUBLICACAO_BLOQUEADA[chave];
        if (outra.includes(`'${slug}'`) || outra.includes(`"${slug}"`)) {
          aspas.push(`${nome}: ${slug}`);
        }
      }
    }
    expect(aspas, 'slugs da primeira criação soletrados entre aspas').toEqual([]);
    // ⛔ QUASE-PAR: nenhum OUTRO arquivo as produz pela constante — o publicador
    // CHAMA a busca e lança o que ela devolve, nunca decide por conta própria
    // (uma segunda cópia da decisão é o cheiro do #1369).
    for (const [nome, outra] of fontes) {
      if (nome === 'criacaoIncerta.ts') continue;
      for (const chave of CHAVES_DO_ANUNCIO_EXISTENTE) {
        const produz =
          outra.includes(`MOTIVO_PUBLICACAO_BLOQUEADA.${chave}`) ||
          outra.includes(`MOTIVO_PROBLEMA_PUBLICACAO.${chave}`);
        expect(produz, `${nome} produz ${MOTIVO_PUBLICACAO_BLOQUEADA[chave]}`).toBe(false);
      }
    }
  });

  it('o anúncio SEMELHANTE (#1911, P5, D15): o produtor é a linha `error_repeated_mtsku` de `problemasPublicacao.ts`, pela CONSTANTE', () => {
    // Um membro só de WIRE com UM produtor de verdade: a linha da tabela de
    // famílias. A âncora é o ARQUIVO — a CLI e o mapa da web podem LER a
    // constante para escolher a NOSSA frase, e essa leitura manteria o membro
    // "produzido" depois de a linha sumir — e a grafia é a da constante.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    const problemas = fontes.get('problemasPublicacao.ts');
    expect(problemas, 'problemasPublicacao.ts fora do universo de O7').toBeDefined();
    expect(problemas ?? '').toContain('MOTIVO_PROBLEMA_PUBLICACAO.anuncioSemelhanteExistente');
    const slug = MOTIVO_PROBLEMA_PUBLICACAO.anuncioSemelhanteExistente;
    const aspas = [...fontes]
      .filter(([, fonte]) => fonte.includes(`'${slug}'`) || fonte.includes(`"${slug}"`))
      .map(([nome]) => nome);
    expect(aspas, `${slug} soletrado entre aspas`).toEqual([]);
  });

  it('as 19 recusas de kit do NÚCLEO: o produtor é `kits/planoKit.ts`, pela CONSTANTE', () => {
    // O passo 19 declarou dezenove membros bloqueados cujo produtor mora em
    // `kits/` (lido por O7 desde o PR 4). A âncora é o ARQUIVO: sem ela, uma
    // menção qualquer em outro módulo de `kits/` deixaria um membro "produzido"
    // depois de o planejador perder a linha que o recusa. E a grafia é a da
    // constante — o planejador nunca soletra um slug entre aspas.
    const plano = fontesQuePodemProduzir(['errosPublicacao.ts']).get('../kits/planoKit.ts');
    expect(plano, 'kits/planoKit.ts fora do universo de O7').toBeDefined();
    const fonte = plano ?? '';
    const semProdutor = CHAVES_DO_NUCLEO_DO_KIT.filter(
      (chave) => !fonte.includes(`MOTIVO_PUBLICACAO_BLOQUEADA.${chave}`),
    );
    expect(semProdutor, 'recusas de kit que o planejador não produz').toEqual([]);
    const aspas = RECUSAS_DE_KIT_DO_NUCLEO.filter(
      (slug) => fonte.includes(`'${slug}'`) || fonte.includes(`"${slug}"`),
    );
    expect(aspas, 'slugs do núcleo soletrados entre aspas em kits/planoKit.ts').toEqual([]);
  });

  it('os 14 motivos só de WIRE: cada um também é escrito por ALGUM outro arquivo', () => {
    // A mesma regra para os membros que só um problema carrega — os dois de
    // `size_chart_info` (passo 18) entraram com um produtor cada (as linhas da
    // tabela de `problemasPublicacao.ts`), os sete de kit (passo 19) com as
    // linhas de `kits/recusaKit.ts`, o anúncio semelhante (#1911, P5) com a sua
    // linha em `problemasPublicacao.ts`, e um membro novo sem produtor fica
    // vermelho aqui.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    expect(fontes.has('problemasPublicacao.ts')).toBe(true);
    expect(fontes.has('../kits/recusaKit.ts')).toBe(true);

    const bloqueados = new Set<string>(Object.values(MOTIVO_PUBLICACAO_BLOQUEADA));
    const soDeWire = Object.entries(MOTIVO_PROBLEMA_PUBLICACAO).filter(
      ([, slug]) => !bloqueados.has(slug),
    );
    expect(soDeWire.map(([chave]) => chave).sort()).toEqual([
      'anuncioPausado',
      'anuncioSemelhanteExistente',
      'bloqueadoPorPromocao',
      'desconhecido',
      'faixaDeComponentes',
      'imagemDeKitDesligada',
      'impostoRecusado',
      'instabilidadeShopee',
      'kitBloqueadoPelaShopee',
      'kitInexistente',
      'kitPrincipalDuplicado',
      'operacaoInvalidaParaKit',
      'tabelaDeMedidasFotoRecusada',
      'tabelaDeMedidasRecusada',
    ]);

    const orfaos: string[] = [];
    for (const [chave, slug] of soDeWire) {
      const grafias = [`'${slug}'`, `"${slug}"`, `MOTIVO_PROBLEMA_PUBLICACAO.${chave}`];
      const temProdutor = [...fontes.values()].some((fonte) =>
        grafias.some((g) => fonte.includes(g)),
      );
      if (!temProdutor) orfaos.push(`${chave} (${slug})`);
    }
    expect(orfaos, 'motivos de wire declarados que NINGUÉM produz').toEqual([]);
  });

  it('M74 — as 7 recusas de KIT: o produtor mora em `kits/`, e O7 LÊ essa pasta', () => {
    // Antes do passo 19 a varredura lia só `anuncios/` e as três rotas. Um
    // membro produzido SÓ em `kits/recusaKit.ts` ficaria órfão — ou, se outra
    // menção qualquer o cobrisse, verde pelo motivo errado. Por isso a âncora é
    // a pasta no universo E o classificador produzindo os sete pela constante.
    const fontes = fontesQuePodemProduzir(['errosPublicacao.ts']);
    const recusaKit = fontes.get('../kits/recusaKit.ts');
    expect(recusaKit, 'kits/recusaKit.ts fora do universo de O7').toBeDefined();

    const semProdutorNoClassificador = CHAVES_DAS_RECUSAS_DE_KIT.filter(
      (chave) => !produzPelaConstante(recusaKit ?? '', chave),
    );
    expect(semProdutorNoClassificador).toEqual([]);

    // ⛔ QUASE-PAR: o `excluir` alcança `kits/` pela chave `../kits/<nome>` —
    // tirar o classificador do universo o tira de verdade.
    expect(fontesQuePodemProduzir(['../kits/recusaKit.ts']).has('../kits/recusaKit.ts')).toBe(
      false,
    );
  });

  it('M164 — ⛔ uma união de TIPOS com o slug entre aspas NÃO produz uma recusa de kit', () => {
    // S3F-06. O7 genérico conta qualquer grafia entre aspas, então uma
    // `type MotivoRecusaKit = '…' | '…'` em `kits/` manteria um membro
    // "produzido" depois de a sua linha da tabela sumir. Para os sete de kit a
    // ÚNICA grafia aceita é a constante — e nenhuma fonte de `kits/` soletra um
    // deles entre aspas.
    const uniao =
      'export type MotivoRecusaKit = \'kit-inexistente\' | "faixa-de-componentes";\n' +
      "const ROTULO = 'kit-principal-duplicado';";
    for (const chave of ['kitInexistente', 'faixaDeComponentes', 'kitPrincipalDuplicado']) {
      expect(produzPelaConstante(uniao, chave), chave).toBe(false);
    }
    // O PAR: a grafia da constante conta.
    expect(
      produzPelaConstante('motivo: MOTIVO_PROBLEMA_PUBLICACAO.kitInexistente,', 'kitInexistente'),
    ).toBe(true);

    const fontesKits = fontesDosKits();
    expect(fontesKits.has('../kits/recusaKit.ts')).toBe(true);
    const aspas: string[] = [];
    for (const [nome, fonte] of fontesKits) {
      for (const chave of CHAVES_DAS_RECUSAS_DE_KIT) {
        const slug = MOTIVO_PROBLEMA_PUBLICACAO[chave];
        if (fonte.includes(`'${slug}'`) || fonte.includes(`"${slug}"`)) {
          aspas.push(`${nome}: ${slug}`);
        }
      }
    }
    expect(aspas, 'slugs de kit soletrados entre aspas em kits/').toEqual([]);
  });

  it('os 11 motivos de tax_info omitido: cada um é escrito pela CONSTANTE companheira', () => {
    // ⚠️ Assimetria deliberada com o teste acima, e ela é o que o mantém
    // afiado: aqui o arquivo que declara (`taxInfoPublicacao.ts`) é também o
    // produtor de nove dos onze, então excluí-lo tornaria o teste impossível de
    // passar. Em troca, a grafia aceita é SÓ a da constante companheira — e ela
    // não aparece na declaração, que soletra slugs crus. Um membro acrescentado
    // à união sem um `MOTIVO_TAX_INFO_OMITIDO.<chave>` em lugar nenhum falha
    // aqui, que é exatamente a propriedade que se quer.
    const fontes = fontesQuePodemProduzir([]);
    expect(fontes.has('taxInfoPublicacao.ts')).toBe(true);
    expect(fontes.has('lerImpostoDoProduto.ts')).toBe(true);

    const orfaos: string[] = [];
    for (const chave of Object.keys(MOTIVO_TAX_INFO_OMITIDO)) {
      const grafia = `MOTIVO_TAX_INFO_OMITIDO.${chave}`;
      if (![...fontes.values()].some((fonte) => fonte.includes(grafia))) orfaos.push(chave);
    }

    expect(orfaos, 'motivos de imposto declarados que NINGUÉM produz').toEqual([]);
    expect(Object.keys(MOTIVO_TAX_INFO_OMITIDO)).toHaveLength(11);
  });

  it('`recusado-incompleto` é produzido pelo publicador, e `sem-operacao` pelo leitor', () => {
    // Os dois membros que NÃO nascem no mapeador puro. Nomeá-los aqui é o que
    // impede o teste acima de continuar verde depois de a nova-tentativa única
    // do C13 ou a cascata de operação serem removidas.
    const publicador = readFileSync(new URL('./publicarAnuncio.ts', RAIZ_ANUNCIOS), 'utf8');
    const leitor = readFileSync(new URL('./lerImpostoDoProduto.ts', RAIZ_ANUNCIOS), 'utf8');

    expect(publicador).toContain(`MOTIVO_TAX_INFO_OMITIDO.${'recusadoIncompleto'}`);
    expect(leitor).toContain(`MOTIVO_TAX_INFO_OMITIDO.${'semOperacao'}`);
  });
});

/**
 * #1911 batch-B review R4-1369-fold#2 — the CROSS-APP pin. The browser cannot
 * import this module, so `apps/web/lib/shopee/anuncioProduto.ts` SPELLS the
 * motivos its Shopee tab keys copy, the attestation exits, the SKU routing and
 * the brand aviso on (`MOTIVO_ANUNCIO_SHOPEE`), and the kit motivos it words
 * itself (`TEXTO_MOTIVO_KIT`'s quoted keys). Nothing else compares those
 * copies with this vocabulary: a server rename would leave the web keyed on a
 * slug no answer carries any more — its exits gone (`criacao-incerta-sem-sku`
 * would lose its only one) and its copy falling back to the wrong sentence —
 * with every suite green. Test 1 above is where a rename starts, and this pin
 * reds in the SAME run.
 *
 * Read as TEXT (the web's own path aliases do not resolve from this app), and
 * checked against `MOTIVO_PROBLEMA_PUBLICACAO` — not the BLOCKED vocabulary:
 * `anuncio-semelhante-existente` is wire-only, and so are two of the kit
 * slugs. The counts are pinned so a slice that silently matches nothing can
 * never pass, and a source with one slug altered must be REPORTED (the
 * scanner's own near-miss).
 *
 * ⚠️ Round 4: `criacao-incerta-encerrada` is a refusal the web MUST word by
 * its slug — on `-ja-vinculada`'s acao-less row it was worded by the draft's
 * state at render time, which a NEW uncertain attempt makes false. So the pin
 * also names it among the slugs the web spells (13 since #2015, 14 since
 * #2099): until the web keys its copy on it, this reds — the server's new
 * answer would otherwise reach a tab that has no sentence for it.
 */
describe('o vocabulário que a WEB soletra (#1911 batch-B review, R4-1369-fold#2)', () => {
  const FONTE_DA_WEB = new URL('../../../../web/lib/shopee/anuncioProduto.ts', import.meta.url);

  /** The text between `abertura` and the first `fechamento` after it — `''` when either is missing. */
  function bloco(fonte: string, abertura: string, fechamento: string): string {
    const inicio = fonte.indexOf(abertura);
    if (inicio < 0) return '';
    const fim = fonte.indexOf(fechamento, inicio + abertura.length);
    return fim < 0 ? '' : fonte.slice(inicio + abertura.length, fim);
  }

  /** `MOTIVO_ANUNCIO_SHOPEE`'s VALUES, one `chave: 'slug',` line each. */
  function slugsDoMotivoDaWeb(fonte: string): string[] {
    const corpo = bloco(fonte, 'export const MOTIVO_ANUNCIO_SHOPEE = {', '} as const');
    return [...corpo.matchAll(/^\s*\w+:\s*'([^']*)',?\s*$/gm)].map((m) => m[1] ?? '');
  }

  /** `TEXTO_MOTIVO_KIT`'s quoted KEYS (a value line holds spaces, a key never does). */
  function slugsDoKitDaWeb(fonte: string): string[] {
    const corpo = bloco(
      fonte,
      'export const TEXTO_MOTIVO_KIT: Readonly<Record<string, string>> = {',
      '\n};',
    );
    return [...corpo.matchAll(/^\s*'([^'\s]+)':/gm)].map((m) => m[1] ?? '');
  }

  const VOCABULARIO = new Set<string>(Object.values(MOTIVO_PROBLEMA_PUBLICACAO));

  function foraDoVocabulario(slugs: readonly string[]): string[] {
    return slugs.filter((s) => !VOCABULARIO.has(s));
  }

  it('os 14 de MOTIVO_ANUNCIO_SHOPEE e os 7 de TEXTO_MOTIVO_KIT são TODOS motivos do servidor — e a web soletra a recusa SEM BUSCA (round 4), a logística não confirmada (#2015) e a logística sem valor gravado (#2099)', () => {
    const fonte = readFileSync(fileURLToPath(FONTE_DA_WEB), 'utf8');
    const motivos = slugsDoMotivoDaWeb(fonte);
    const kit = slugsDoKitDaWeb(fonte);

    // Âncoras anti-vacuidade: o arquivo foi lido e cada fatia achou o seu bloco.
    expect(motivos).toHaveLength(14);
    expect(kit).toHaveLength(7);
    expect(new Set(motivos).size).toBe(14);
    // #2015 (Lucas D3): the tab words the provenance refusal and keeps the
    // weight button off its row — a server rename would otherwise bring it back.
    expect(motivos).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.logisticaNaoConfirmada);
    // #2099 (CPY-4): the same for the import-remedy refusal with NO readable
    // value — worded by the tab, no weight button on its row.
    expect(motivos).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.logisticaSemValorGravado);
    expect(motivos).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaSemSku);
    expect(motivos).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaJaVinculada);
    // Round 4: the attestation's refusal on a draft that no longer records the
    // attempt (no look-up ran) has its OWN slug, and the tab must word it.
    expect(motivos).toContain(MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaEncerrada);

    expect(foraDoVocabulario(motivos), 'MOTIVO_ANUNCIO_SHOPEE fora do vocabulário').toEqual([]);
    expect(foraDoVocabulario(kit), 'TEXTO_MOTIVO_KIT fora do vocabulário').toEqual([]);
  });

  it('⛔ quase-par: UM slug alterado na fonte da web é DENUNCIADO — o leitor não é vácuo', () => {
    const fonte = readFileSync(fileURLToPath(FONTE_DA_WEB), 'utf8');
    const semSku = MOTIVO_PUBLICACAO_BLOQUEADA.criacaoIncertaSemSku;
    const renomeado = fonte.replace(`'${semSku}'`, `'${semSku}-v2'`);
    expect(renomeado).not.toBe(fonte);
    expect(foraDoVocabulario(slugsDoMotivoDaWeb(renomeado))).toEqual([`${semSku}-v2`]);
    expect(slugsDoMotivoDaWeb(renomeado)).toHaveLength(14);

    const kitRenomeado = fonte.replace(
      `'${MOTIVO_PUBLICACAO_BLOQUEADA.principalObrigatorio}':`,
      `'${MOTIVO_PUBLICACAO_BLOQUEADA.principalObrigatorio}-v2':`,
    );
    expect(kitRenomeado).not.toBe(fonte);
    expect(foraDoVocabulario(slugsDoKitDaWeb(kitRenomeado))).toEqual([
      `${MOTIVO_PUBLICACAO_BLOQUEADA.principalObrigatorio}-v2`,
    ]);
  });
});
