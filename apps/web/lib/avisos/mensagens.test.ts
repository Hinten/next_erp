import { describe, expect, it } from 'vitest';
import {
  CANAL_AVISO,
  MOTIVO_CONTA_AMAZON,
  MOTIVO_ENTREGA_COM_PROBLEMA,
  MOTIVO_FRETE_NAO_SUPORTADO_LI,
  MOTIVO_IMPORTACAO_PARADA_AMAZON,
  MOTIVO_IMPORTACAO_PARADA_LI,
  MOTIVO_PEDIDO_AMAZON,
  MOTIVO_PEDIDO_CONTESTADO_LI,
  MOTIVO_RASTREIO_DIVERGENTE_LI,
  MOTIVO_REVERSAO_COM_ETIQUETA_LI,
  PENDENCIA_RECLAMACAO,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO,
  TIPO_AVISO,
  TIPO_AVISO_LABELS,
  avisoReceitaKitShopee,
  avisoSchema,
  motivoContaAmazonSchema,
  motivoEntregaComProblemaSchema,
  motivoFreteNaoSuportadoLiSchema,
  motivoImportacaoParadaAmazonSchema,
  motivoImportacaoParadaLiSchema,
  motivoPedidoAmazonSchema,
  motivoPedidoContestadoLiSchema,
  motivoRastreioDivergenteLiSchema,
  motivoReversaoComEtiquetaLiSchema,
  pendenciaReclamacaoSchema,
  situacaoAnuncioForaDaSincronizacaoSchema,
  CODIGO_SITUACAO_LI,
  veredictoDoCodigoLi,
  type RespostaConferenciaPagamentoLi,
  type SituacaoAnuncioForaDaSincronizacao,
} from '@delfrance/schemas';
import {
  decidirConferenciaImpressaoLi,
  decidirConferenciaPagamentoLi,
  type ConferenciaPagamentoLi,
} from '@/lib/loja-integrada/conferenciaPagamento';
import { MENSAGENS_POR_TIPO } from './mensagens';

/**
 * The two dispatch tipos of Shopee step 15b (#1744), rendered with the params
 * their producer writes (`apps/shopee/lib/shopee/avisos/despachoAutomatico.ts`),
 * the return tipo of step 17 (#1525) further down, and the Mercado Livre
 * link-audit tipo (#1200) after it.
 *
 * `rotas.test.ts` already proves every row renders `{}` without "undefined".
 * This file pins the sentences verbatim and renders the producers' planos
 * as LITERALS: `apps/web` has no dependency edge to `apps/shopee`, so a copied
 * literal is the only way to hold the writer's params against the reader's
 * wording — the producer's own test asserts the same values.
 */

const AGORA_US = 1_760_000_000_000_000;
const ORDER_SN = '260910KJBHUJDM';
const PEDIDO_ID = '0123456789abcdef'.repeat(4);

/** The producer's `situacao` for `nfe-pendente` (class `nfe`). */
const SITUACAO_NFE_PENDENTE =
  'emita a NF-e do pedido — a Shopee só libera o envio com a nota validada, e o despacho ' +
  'automático é feito assim que ela validar';
/** The producer's `situacao` for `precisa-escolha` (class `manual`). */
const SITUACAO_PRECISA_ESCOLHA =
  'organize o envio pelo checkout ou pela Central do Vendedor — a Shopee pede uma escolha de ' +
  'endereço, horário ou modalidade que o despacho automático não faz sozinho';

const URL_INTERNA = { rota: ROTAS_AVISO.despachoCheckout.build(PEDIDO_ID), campo: null };

/** What the producer opens for an invoice-pending package (class `nfe`). */
const PLANO_DESPACHO_NFE = {
  tipo: TIPO_AVISO.despachoAutomaticoPendente,
  severidade: SEVERIDADE_AVISO.atencao,
  canal: CANAL_AVISO.shopee,
  params: { pedido: ORDER_SN, situacao: SITUACAO_NFE_PENDENTE },
  motivo: 'nfe-pendente',
  urlInterna: URL_INTERNA,
};

/** What the producer opens when the arrange needs a human choice (class `manual`). */
const PLANO_DESPACHO_MANUAL = {
  tipo: TIPO_AVISO.despachoAutomaticoPendente,
  severidade: SEVERIDADE_AVISO.critico,
  canal: CANAL_AVISO.shopee,
  params: { pedido: ORDER_SN, situacao: SITUACAO_PRECISA_ESCOLHA },
  motivo: 'precisa-escolha',
  urlInterna: URL_INTERNA,
};

/** What the producer opens once a print-deadline channel's shipment is arranged. */
const PLANO_ETIQUETA = {
  tipo: TIPO_AVISO.etiquetaComPrazo,
  severidade: SEVERIDADE_AVISO.atencao,
  canal: CANAL_AVISO.shopee,
  params: { pedido: ORDER_SN },
  urlInterna: URL_INTERNA,
};

/** The plano as the bell reads it back: through the schema, with the writer's stamps. */
function comoArmazenado(plano: object) {
  return avisoSchema.parse({ ...plano, criadoEm: AGORA_US, atualizadoEm: AGORA_US });
}

describe('MENSAGENS_POR_TIPO.despachoAutomaticoPendente', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.despachoAutomaticoPendente];

  it('renders the sentence verbatim with every param', () => {
    expect(mensagem.corpo({ pedido: ORDER_SN, situacao: 'faça X' })).toBe(
      `O despacho automático de um pacote do pedido ${ORDER_SN} não foi feito: faça X. ` +
        'Sem uma tentativa de despacho, a Shopee cancela o pedido.',
    );
  });

  it('renders `{}` with the placeholder in both slots, never "undefined"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(
      'O despacho automático de um pacote do pedido — não foi feito: —. ' +
        'Sem uma tentativa de despacho, a Shopee cancela o pedido.',
    );
    expect(corpo).not.toContain('undefined');
  });

  it('renders both producer planos as stored, each param in its slot', () => {
    for (const plano of [PLANO_DESPACHO_NFE, PLANO_DESPACHO_MANUAL]) {
      const aviso = comoArmazenado(plano);
      const corpo = mensagem.corpo(aviso.params);
      expect(corpo, plano.motivo).toContain(`do pedido ${ORDER_SN} não foi feito`);
      expect(corpo, plano.motivo).toContain(`não foi feito: ${plano.params.situacao}. Sem`);
      expect(corpo, plano.motivo).not.toContain('undefined');
    }
  });

  it('is titled like its label and carries no runbook — the checkout is the in-app fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.despachoAutomaticoPendente);
    expect(mensagem.runbook).toBeUndefined();
  });
});

describe('MENSAGENS_POR_TIPO.etiquetaComPrazo', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.etiquetaComPrazo];
  const RESTO =
    ' já está organizado. Emita e imprima a etiqueta em até 1 hora após a criação do pedido — ' +
    'a Shopee exige isso neste canal de entrega rápida. Se ela já foi impressa, nada a fazer: ' +
    'o aviso se encerra quando a Shopee registrar a coleta.';

  it('renders the sentence verbatim with every param', () => {
    expect(mensagem.corpo({ pedido: ORDER_SN })).toBe(`O envio do pedido ${ORDER_SN}${RESTO}`);
  });

  it('renders `{}` with the placeholder, never "undefined"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(`O envio do pedido —${RESTO}`);
    expect(corpo).not.toContain('undefined');
  });

  it('renders the producer plano as stored, the pedido in its slot', () => {
    const corpo = mensagem.corpo(comoArmazenado(PLANO_ETIQUETA).params);
    expect(corpo).toBe(`O envio do pedido ${ORDER_SN}${RESTO}`);
  });

  it('is titled like its label and carries no runbook — the checkout is the in-app fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.etiquetaComPrazo);
    expect(mensagem.runbook).toBeUndefined();
  });
});

/**
 * The return tipo of Shopee step 17 (#1525), rendered with the params its
 * producer writes (`apps/shopee/lib/shopee/devolucoes/avisoDevolucao.ts`):
 * exactly `{ pedido, devolucao, pendencia }`, `pendencia` a CODE.
 */
describe('MENSAGENS_POR_TIPO.entregaComProblema', () => {
  const mensagem = MENSAGENS_POR_TIPO.entregaComProblema;
  const ENCERRA =
    ' O aviso se encerra quando o Melhor Envio informar outra situação, ou quando você marcar ' +
    'o frete como "Entregue" ou "Devolvido ao remetente" no pedido.';

  it('a failed delivery: who to call and what to check, verbatim', () => {
    expect(
      mensagem.corpo({ pedido: '101', motivo: MOTIVO_ENTREGA_COM_PROBLEMA.falhaNaEntrega }),
    ).toBe(
      'A transportadora não conseguiu entregar o pedido 101. Confirme o endereço com o cliente ' +
        'e veja no painel do Melhor Envio se haverá nova tentativa ou se o pacote volta.' +
        ENCERRA,
    );
  });

  it('an interrupted delivery: verbatim, and it never says the delivery FAILED', () => {
    const corpo = mensagem.corpo({ pedido: '101', motivo: MOTIVO_ENTREGA_COM_PROBLEMA.suspenso });
    expect(corpo).toBe(
      'A entrega do pedido 101 foi interrompida. Veja o motivo no painel do Melhor Envio: ' +
        'pode faltar uma ação do cliente.' +
        ENCERRA,
    );
    expect(corpo).not.toContain('não conseguiu entregar');
  });

  it('every motivo has its own sentence', () => {
    const corpos = motivoEntregaComProblemaSchema.options.map((motivo) =>
      mensagem.corpo({ pedido: '101', motivo }),
    );
    expect(new Set(corpos).size).toBe(motivoEntregaComProblemaSchema.options.length);
  });

  it('falls back on an unknown, absent or inherited code — never "undefined"', () => {
    const casos: Array<Record<string, string>> = [
      { pedido: '101', motivo: 'enderecoNaoEncontrado' },
      { pedido: '101', motivo: 'toString' },
      { pedido: '101' },
    ];
    for (const params of casos) {
      expect(mensagem.corpo(params)).toBe(
        'A entrega do pedido 101 está com problema na transportadora.' + ENCERRA,
      );
    }
  });

  it('is titled like its label', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.entregaComProblema);
  });
});

describe('MENSAGENS_POR_TIPO.reclamacaoAguardandoVendedor', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.reclamacaoAguardandoVendedor];
  const RETURN_SN = '260910ABCDE0001';
  const RESTO =
    '. Sem resposta até o prazo, o canal decide sozinho — em geral a favor do comprador. ' +
    'Abra a aba Incidentes do pedido.';
  const corpoCom = (pendencia: string | number | undefined) =>
    mensagem.corpo({
      pedido: ORDER_SN,
      devolucao: RETURN_SN,
      ...(pendencia === undefined ? {} : { pendencia }),
    });

  it('renders every pendência code as its own phrase, in its slot', () => {
    const FRASES: Record<string, string> = {
      [PENDENCIA_RECLAMACAO.responderSolicitacao]: 'responda à solicitação de devolução',
      [PENDENCIA_RECLAMACAO.responderProposta]:
        'o comprador fez uma proposta e aguarda sua resposta',
      [PENDENCIA_RECLAMACAO.enviarEvidencias]: 'o canal pediu evidências',
    };
    // Every member of the closed set has a pinned phrase — a code added to the
    // schema without one fails here, not as a blank slot in the bell.
    expect(Object.keys(FRASES).sort()).toEqual([...pendenciaReclamacaoSchema.options].sort());
    for (const [codigo, frase] of Object.entries(FRASES)) {
      expect(corpoCom(codigo), codigo).toBe(
        `A devolução ${RETURN_SN} do pedido ${ORDER_SN} aguarda você: ${frase}${RESTO}`,
      );
    }
  });

  it('falls back on an unknown, absent or inherited code — never "undefined"', () => {
    // A code newer than this build, a near-miss spelling, the pickup that is NOT
    // a pendência in v1, a number, nothing at all, and a key every object inherits.
    for (const pendencia of [
      'organizar-coleta',
      'responder_solicitacao',
      'RESPONDER-SOLICITACAO',
      '',
      0,
      undefined,
      'toString',
      '__proto__',
    ]) {
      const corpo = corpoCom(pendencia);
      expect(corpo, String(pendencia)).toBe(
        `A devolução ${RETURN_SN} do pedido ${ORDER_SN} aguarda você: ` +
          `confira a situação da devolução${RESTO}`,
      );
      expect(corpo, String(pendencia)).not.toContain('undefined');
    }
  });

  it('renders `{}` with the placeholders and the fallback, never "undefined"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(
      `A devolução — do pedido — aguarda você: confira a situação da devolução${RESTO}`,
    );
    expect(corpo).not.toContain('undefined');
  });

  it('interpolates no `params.prazo` — the deadline is the `prazo` FIELD', () => {
    // A `prazo` param through `p()` would print the raw µs integer as if it were a
    // date; the bell formats the field for every tipo (#1751).
    const prazoUs = AGORA_US + 86_400_000_000;
    const corpo = mensagem.corpo({
      pedido: ORDER_SN,
      devolucao: RETURN_SN,
      pendencia: PENDENCIA_RECLAMACAO.responderProposta,
      prazo: prazoUs,
    });
    expect(corpo).not.toContain(String(prazoUs));
    expect(corpo).toBe(corpoCom(PENDENCIA_RECLAMACAO.responderProposta));
  });

  it('renders the producer plano as stored, with the prazo on the field', () => {
    const prazoUs = AGORA_US + 86_400_000_000;
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.reclamacaoAguardandoVendedor,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.shopee,
      params: {
        pedido: ORDER_SN,
        devolucao: RETURN_SN,
        pendencia: PENDENCIA_RECLAMACAO.enviarEvidencias,
      },
      motivo: 'REQUESTED',
      urlInterna: { rota: ROTAS_AVISO.pedido.build(PEDIDO_ID), campo: null },
      prazo: prazoUs,
    });
    expect(aviso.prazo).toBe(prazoUs);
    expect(aviso.urlInterna?.rota).toBe(`/pedidos/${PEDIDO_ID}/editar`);
    expect(mensagem.corpo(aviso.params)).toBe(
      `A devolução ${RETURN_SN} do pedido ${ORDER_SN} aguarda você: o canal pediu evidências${RESTO}`,
    );
  });

  it('is titled like its label and carries no runbook — the panel is the in-app fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.reclamacaoAguardandoVendedor);
    expect(mensagem.runbook).toBeUndefined();
  });
});

/**
 * #847 — the producer is `apps/mercado-livre/lib/marketplace/anuncios/avisoCategoria.ts`.
 * Same rule as the Shopee planos above: no dependency edge reaches it from here, so
 * the plano is a LITERAL, and the producer's own test pins the same params.
 */
describe('MENSAGENS_POR_TIPO.anuncioCategoriaAlterada', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.anuncioCategoriaAlterada];
  const RESTO =
    ' Confira se a nova categoria tem fórmulas e impostos configurados (sem fórmulas, valem ' +
    'as padrão da lista), troque a categoria do produto e das variações, e recalcule o ' +
    'preço. O aviso se encerra quando a categoria do produto for alterada.';
  const COMPLETO = {
    anuncio: 'MLB4567',
    categoriaErpId: 'MLB1',
    categoriaErpNome: 'Roupas > Camisetas',
    categoriaMlId: 'MLB2',
    categoriaMlNome: 'Roupas > Camisetas e Regatas',
    comissaoCategoriaErpPct: 16,
    comissaoCategoriaMlPct: 11.5,
  };

  it('renders the sentence verbatim with every param, the commission in pt-BR', () => {
    expect(mensagem.corpo(COMPLETO)).toBe(
      'O Mercado Livre moveu o anúncio MLB4567 para a categoria Roupas > Camisetas e Regatas ' +
        '(MLB2), mas o produto continua na categoria Roupas > Camisetas (MLB1) — é ela que ' +
        'escolhe as fórmulas de preço (comissão, frete) e as regras de imposto da NF-e. ' +
        `Comissão estimada pelo Mercado Livre: 16% → 11,5%.${RESTO}`,
    );
  });

  it('ids only: no names, no fees — the bare ids, and NO commission sentence', () => {
    expect(
      mensagem.corpo({ anuncio: 'MLB4567', categoriaErpId: 'MLB1', categoriaMlId: 'MLB2' }),
    ).toBe(
      'O Mercado Livre moveu o anúncio MLB4567 para a categoria MLB2, mas o produto continua ' +
        'na categoria MLB1 — é ela que escolhe as fórmulas de preço (comissão, frete) e as ' +
        `regras de imposto da NF-e.${RESTO}`,
    );
  });

  it('ONE fee alone, or a fee stored as text, renders no commission sentence', () => {
    const base = { anuncio: 'MLB4567', categoriaErpId: 'MLB1', categoriaMlId: 'MLB2' };
    expect(mensagem.corpo({ ...base, comissaoCategoriaErpPct: 16 })).not.toContain('Comissão');
    expect(
      mensagem.corpo({ ...base, comissaoCategoriaErpPct: '16', comissaoCategoriaMlPct: 11 }),
    ).not.toContain('Comissão');
  });

  it('renders `{}` with placeholders, never "undefined"', () => {
    const texto = mensagem.corpo({});
    expect(texto).not.toContain('undefined');
    expect(texto).toContain('o anúncio — para a categoria —');
  });

  it('the producer plano parses as stored, pointing at the produto', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.anuncioCategoriaAlterada,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.mercadoLivre,
      params: COMPLETO,
      urlInterna: { rota: ROTAS_AVISO.produto.build('prod-1'), campo: null },
    });
    expect(aviso.params).toEqual(COMPLETO);
    expect(aviso.urlInterna?.rota).toBe('/produtos/prod-1');
  });

  it('is titled like its label and carries no runbook — the produto is the in-app fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.anuncioCategoriaAlterada);
    expect(mensagem.runbook).toBeUndefined();
  });
});

/**
 * The link-audit tipo of #1200, rendered with the params its producer writes
 * (`apps/mercado-livre/lib/marketplace/estoque/auditoriaNaoEnumerados.ts`):
 * exactly `{ situacao, anuncio, anuncios }`, `situacao` a CODE and `anuncios` a
 * NUMBER. Same reason for the literals as above — `apps/web` has no dependency
 * edge to `apps/mercado-livre`.
 */
describe('MENSAGENS_POR_TIPO.anuncioForaDaSincronizacao', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.anuncioForaDaSincronizacao];
  const ITEM_ID = 'MLB1234567890';
  const PRODUTO_ID = 'produto-123';
  const INTEGRACAO_ID = 'integracao-ml-1';
  const INICIO = 'está ativo no canal, mas não recebe estoque nem preço automaticamente: ';
  const FRASES: Record<SituacaoAnuncioForaDaSincronizacao, string> = {
    [SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.linkEmVariacao]:
      'ele está vinculado a uma variação, e não ao produto pai — refaça o vínculo no produto pai',
    [SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.paiIdInvalido]:
      'o cadastro do produto tem um vínculo de produto pai inválido — corrija o cadastro do ' +
      'produto',
    [SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.produtoAusente]:
      'ele aponta para um produto que não existe mais — encerre o anúncio no canal ou peça a ' +
      'remoção do vínculo órfão',
  };
  const corpoCom = (situacao: string | number | undefined, anuncios: string | number = 1) =>
    mensagem.corpo({
      anuncio: ITEM_ID,
      anuncios,
      ...(situacao === undefined ? {} : { situacao }),
    });

  it('renders every situação code as its own phrase, in its slot', () => {
    // Every member of the closed set has a pinned phrase — a code added to the
    // schema without one fails here, not as a blank slot in the bell.
    expect(Object.keys(FRASES).sort()).toEqual(
      [...situacaoAnuncioForaDaSincronizacaoSchema.options].sort(),
    );
    for (const [codigo, frase] of Object.entries(FRASES)) {
      expect(corpoCom(codigo), codigo).toBe(`O anúncio ${ITEM_ID} ${INICIO}${frase}.`);
    }
  });

  it('never names a channel — the tipo is channel-neutral', () => {
    for (const codigo of situacaoAnuncioForaDaSincronizacaoSchema.options) {
      expect(corpoCom(codigo, 3), codigo).not.toMatch(/mercado ?livre/i);
    }
  });

  it('falls back on an unknown, absent or inherited code — never "undefined"', () => {
    // The healed class (no aviso, so no phrase), the walk's own code that the
    // producer maps FROM, a near-miss spelling, a number, nothing at all, and a
    // key every object inherits.
    for (const situacao of [
      'conta-fora-do-produto',
      'NAO_ENUMERADO_LINK_EM_VARIACAO',
      'link_em_variacao',
      '',
      0,
      undefined,
      'toString',
      '__proto__',
    ]) {
      const corpo = corpoCom(situacao);
      expect(corpo, String(situacao)).toBe(
        `O anúncio ${ITEM_ID} ${INICIO}confira o vínculo do anúncio.`,
      );
      expect(corpo, String(situacao)).not.toContain('undefined');
    }
  });

  it('renders `{}` with the placeholder and the fallback, never "undefined"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(`O anúncio — ${INICIO}confira o vínculo do anúncio.`);
    expect(corpo).not.toContain('undefined');
  });

  it('renders an empty item id (a link that names none) as the placeholder', () => {
    expect(
      mensagem.corpo({
        situacao: SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.produtoAusente,
        anuncio: '',
        anuncios: 1,
      }),
    ).toMatch(/^O anúncio — está ativo no canal/);
  });

  it('adds the count sentence only when the produto has MORE than one such anúncio', () => {
    const codigo = SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.linkEmVariacao;
    const base = `O anúncio ${ITEM_ID} ${INICIO}${FRASES[codigo]}.`;
    expect(corpoCom(codigo, 1)).toBe(base);
    expect(corpoCom(codigo, 2)).toBe(`${base} Este produto tem 2 anúncios nessa situação.`);
    expect(corpoCom(codigo, 3)).toBe(`${base} Este produto tem 3 anúncios nessa situação.`);
    // The producer writes a NUMBER; a string count is not parsed into a guess,
    // and a zero or absent count adds nothing.
    expect(corpoCom(codigo, '3')).toBe(base);
    expect(corpoCom(codigo, 0)).toBe(base);
    expect(mensagem.corpo({ situacao: codigo, anuncio: ITEM_ID }), 'sem `anuncios`').toBe(base);
  });

  it('renders both producer route shapes as stored, the code in `motivo` too', () => {
    // `produto-ausente` lands on the CONTA's channel page — a produto that no
    // longer exists has no page to open; every other situação lands on the produto.
    const planos = [
      {
        situacao: SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.linkEmVariacao,
        rota: ROTAS_AVISO.produto.build(PRODUTO_ID),
        esperada: `/produtos/${PRODUTO_ID}`,
      },
      {
        situacao: SITUACAO_ANUNCIO_FORA_DA_SINCRONIZACAO.produtoAusente,
        rota: ROTAS_AVISO.canalMercadoLivre.build(INTEGRACAO_ID),
        esperada: `/canais/mercado-livre/${INTEGRACAO_ID}`,
      },
    ];
    for (const { situacao, rota, esperada } of planos) {
      const params = { situacao, anuncio: ITEM_ID, anuncios: 3 };
      const aviso = comoArmazenado({
        tipo: TIPO_AVISO.anuncioForaDaSincronizacao,
        severidade: SEVERIDADE_AVISO.atencao,
        canal: CANAL_AVISO.mercadoLivre,
        params,
        motivo: situacao,
        urlInterna: { rota, campo: null },
      });
      expect(aviso.tipo, situacao).toBe(TIPO_AVISO.anuncioForaDaSincronizacao);
      expect(aviso.severidade, situacao).toBe(SEVERIDADE_AVISO.atencao);
      expect(aviso.canal, situacao).toBe(CANAL_AVISO.mercadoLivre);
      expect(aviso.params, situacao).toEqual(params);
      expect(aviso.motivo, situacao).toBe(situacao);
      expect(aviso.urlInterna?.rota, situacao).toBe(esperada);
      // A periodic observation by one scheduled writer: no provider clock, no deadline.
      expect(aviso.relogioEvento, situacao).toBeNull();
      expect(aviso.prazo, situacao).toBeNull();
      expect(mensagem.corpo(aviso.params), situacao).toBe(
        `O anúncio ${ITEM_ID} ${INICIO}${FRASES[situacao]}. ` +
          'Este produto tem 3 anúncios nessa situação.',
      );
    }
  });

  it('is titled like its label and carries no runbook — the cadastro is the in-app fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.anuncioForaDaSincronizacao);
    expect(mensagem.runbook).toBeUndefined();
  });
});

describe('the producer planos as stored', () => {
  it('parse, keeping the checkout route and the class severity', () => {
    // A plano the schema rejected would never reach the bell at all; one it
    // reshaped would render something the producer never wrote.
    const nfe = comoArmazenado(PLANO_DESPACHO_NFE);
    expect(nfe.severidade).toBe(SEVERIDADE_AVISO.atencao);
    expect(nfe.params).toEqual(PLANO_DESPACHO_NFE.params);
    expect(nfe.urlInterna).toEqual({
      rota: `/despacho/checkout?pedido=${PEDIDO_ID}`,
      campo: null,
    });
    expect(nfe.prazo).toBeNull();

    expect(comoArmazenado(PLANO_DESPACHO_MANUAL).severidade).toBe(SEVERIDADE_AVISO.critico);
    expect(comoArmazenado(PLANO_ETIQUETA).params).toEqual({ pedido: ORDER_SN });
  });
});

/**
 * The native-kit recipe tipo of Shopee step 19 (#1527). Its ONE definition
 * (`avisoReceitaKitShopee`) sits in `@delfrance/schemas`, so — unlike the
 * dispatch planos above — the writer's own builder is rendered here, not a
 * copied literal.
 *
 * ⚠️ M30: the order of the advice is the safety property. A #1450 repoint of the
 * map flips the ERP fingerprint while Shopee's recipe is unchanged, and a
 * recriar deletes a LIVE listing — so the sentence must say "Republicar" FIRST,
 * and its "Recriar kit" must name the link, never a bare "recrie". Since step 21
 * (#1529, T11) both are buttons of the produto's Shopee tab: the sentence names
 * them, never a command line.
 */
describe('MENSAGENS_POR_TIPO.shopeeKitReceitaDivergente', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.shopeeKitReceitaDivergente];
  const KIT = 'k1';
  const ITEM_ID = 2500139870;
  const VINCULO = 'l-kit-1';
  /** CLI copy — a script name, a flag or the word — never reaches the inbox (lens 8). */
  const TEXTO_DE_TERMINAL = /publicar:anuncio|(^|\s)--[a-z]|comando/i;

  const corpoEsperado = (kit: string, anuncio: string, vinculo: string, variacoes: string) =>
    `A composição das variações ${variacoes} do kit ${kit} mudou no ERP, mas o kit ` +
    `${anuncio} na Shopee continua com a receita antiga — a Shopee não permite alterar componentes ` +
    'nem quantidades de um kit, então o estoque que ela calcula pode estar errado. Use "Republicar" no anúncio, ' +
    'na aba Shopee do produto: se a composição na Shopee já for a mesma, este aviso se resolve sozinho. ' +
    `Senão, use "Recriar kit" no anúncio do vínculo ${vinculo} ou volte a composição ao que ` +
    'está na Shopee.';

  /**
   * The same sentence when the aviso names NO link (the builder's `—`, or the
   * param absent): it never prints a dangling "vínculo —" — it sends the
   * operator to the link the republish (already the first step) names for a
   * divergent kit.
   */
  const corpoSemVinculoEsperado = (kit: string, anuncio: string, variacoes: string) =>
    `A composição das variações ${variacoes} do kit ${kit} mudou no ERP, mas o kit ` +
    `${anuncio} na Shopee continua com a receita antiga — a Shopee não permite alterar componentes ` +
    'nem quantidades de um kit, então o estoque que ela calcula pode estar errado. Use "Republicar" no anúncio, ' +
    'na aba Shopee do produto: se a composição na Shopee já for a mesma, este aviso se resolve sozinho. ' +
    'Senão, use "Recriar kit" no anúncio que a republicação indicar ou volte a composição ao que ' +
    'está na Shopee.';

  it('renders the sentence verbatim with every param', () => {
    expect(
      mensagem.corpo({ kit: KIT, anuncio: String(ITEM_ID), vinculo: VINCULO, variacoes: 'c1, c2' }),
    ).toBe(corpoEsperado(KIT, String(ITEM_ID), VINCULO, 'c1, c2'));
  });

  it('T11 — names the tab’s buttons, never a command line, with or without a link', () => {
    const casos: Record<string, string>[] = [
      { kit: KIT, anuncio: '1', vinculo: VINCULO, variacoes: 'c1' },
      { kit: KIT, anuncio: '1', vinculo: '—', variacoes: 'c1' },
      {},
    ];
    for (const params of casos) {
      const corpo = mensagem.corpo(params);
      expect(corpo).toContain('na aba Shopee do produto');
      expect(corpo).not.toMatch(TEXTO_DE_TERMINAL);
    }
  });

  it('M30 — tells the operator to republish FIRST, before any recriar', () => {
    const corpo = mensagem.corpo({ kit: KIT, anuncio: '1', vinculo: VINCULO, variacoes: 'c1' });
    expect(corpo).toContain('Use "Republicar" no anúncio');
    expect(corpo).toContain('este aviso se resolve sozinho');
    expect(corpo.indexOf('Republicar')).toBeGreaterThan(-1);
    expect(corpo.indexOf('Republicar')).toBeLessThan(corpo.indexOf('Recriar kit'));
  });

  it('M30 — the recriar names its link, and there is exactly one recriar', () => {
    const corpo = mensagem.corpo({ kit: KIT, anuncio: '1', vinculo: VINCULO, variacoes: 'c1' });
    expect(corpo).toContain('no anúncio do vínculo ' + VINCULO);
    expect([...corpo.matchAll(/Recriar kit/g)]).toHaveLength(1);
  });

  it('renders `{}` with the placeholder in every slot, never "undefined" — and no dangling link', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(corpoSemVinculoEsperado('—', '—', '—'));
    expect(corpo).not.toContain('undefined');
    expect(corpo).not.toContain('vínculo —');
  });

  it('renders what the ONE builder writes, each param in its slot (writer → reader)', () => {
    const plano = avisoReceitaKitShopee({
      integracaoId: 'int-1',
      kitProdutoId: KIT,
      itemId: ITEM_ID,
      linkDocId: VINCULO,
      variacoesDivergentes: ['c2', 'c1'],
    });
    const aviso = comoArmazenado(plano);
    expect(aviso.tipo).toBe(TIPO_AVISO.shopeeKitReceitaDivergente);
    // ⚠️ Still the Kit field (residual 23): the aviso opens the produto one tab
    // from the Shopee tab its copy names — a persisted producer field.
    expect(aviso.urlInterna).toEqual({ rota: `/produtos/${KIT}`, campo: 'componentesKit' });
    expect(mensagem.corpo(aviso.params)).toBe(
      corpoEsperado(KIT, String(ITEM_ID), VINCULO, 'c1, c2'),
    );
  });

  it('renders the builder’s `—` for an unknown item and link without a dangling reference', () => {
    const plano = avisoReceitaKitShopee({
      integracaoId: 'int-1',
      kitProdutoId: KIT,
      itemId: null,
      linkDocId: null,
      variacoesDivergentes: ['c1'],
    });
    const corpo = mensagem.corpo(comoArmazenado(plano).params);
    expect(corpo).toBe(corpoSemVinculoEsperado(KIT, '—', 'c1'));
    expect(corpo).not.toContain('undefined');
    expect(corpo).not.toContain('null');
    expect(corpo).not.toContain('vínculo —');
  });

  it('M30 — a link the aviso does not know prints NO "vínculo —": it points to the link the republish names', () => {
    // The builder's `—`, an absent param and an empty one all mean "no link".
    const semVinculo: Record<string, string>[] = [
      { kit: KIT, anuncio: '1', vinculo: '—', variacoes: 'c1' },
      { kit: KIT, anuncio: '1', variacoes: 'c1' },
      { kit: KIT, anuncio: '1', vinculo: '', variacoes: 'c1' },
    ];
    for (const params of semVinculo) {
      const corpo = mensagem.corpo(params);
      expect(corpo).toBe(corpoSemVinculoEsperado(KIT, '1', 'c1'));
      expect(corpo).not.toMatch(/vínculo\s+—/);
      expect([...corpo.matchAll(/Recriar kit/g)]).toHaveLength(1);
      // Still republish FIRST — the republish is what names the link.
      expect(corpo.indexOf('Republicar')).toBeLessThan(corpo.indexOf('Recriar kit'));
    }
  });

  it('NEAR-MISS: a KNOWN link keeps naming it, byte-for-byte', () => {
    const corpo = mensagem.corpo({ kit: KIT, anuncio: '1', vinculo: VINCULO, variacoes: 'c1' });
    expect(corpo).toBe(corpoEsperado(KIT, '1', VINCULO, 'c1'));
    expect(corpo).not.toBe(corpoSemVinculoEsperado(KIT, '1', 'c1'));
  });

  it('is titled like its label and carries no runbook — the produto’s Shopee tab is the fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.shopeeKitReceitaDivergente);
    expect(mensagem.runbook).toBeUndefined();
  });
});

/**
 * The two Loja Integrada tipos of step 2 (#1829), rendered with the params their
 * producers write (`apps/loja-integrada/lib/lojaIntegrada/avisos/avisos.ts`):
 * expiry `{ loja, dias, expiraEm }` — `dias` a NUMBER, `expiraEm` a
 * `YYYY-MM-DD` civil date — and reconexão `{ loja, status }`.
 */
describe('MENSAGENS_POR_TIPO.lojaIntegradaTokenExpirando', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaTokenExpirando];
  const LOJA = 'Conta A';
  const RENOVE = 'Renove no painel e atualize a validade no ERP.';
  const VENCIDO =
    'Se o token não foi renovado no painel, ele foi revogado — gere um novo e salve-o no ERP. ' +
    'Se foi renovado, atualize a validade no ERP.';

  it('renders the conta, the days and the date (DD/MM/AAAA) in their slots', () => {
    expect(mensagem.corpo({ loja: LOJA, dias: 12, expiraEm: '2026-11-02' })).toBe(
      `O token da Loja Integrada da loja ${LOJA} vence em 12 dia(s) (02/11/2026). ${RENOVE}`,
    );
  });

  it('says "vence hoje" at zero days, and keeps one day apart from it', () => {
    expect(mensagem.corpo({ loja: LOJA, dias: 0, expiraEm: '2026-11-02' })).toBe(
      `O token da Loja Integrada da loja ${LOJA} vence hoje (02/11/2026). ${RENOVE}`,
    );
    expect(mensagem.corpo({ loja: LOJA, dias: 1, expiraEm: '2026-11-02' })).toBe(
      `O token da Loja Integrada da loja ${LOJA} vence em 1 dia(s) (02/11/2026). ${RENOVE}`,
    );
  });

  it('says the date has passed at negative days — never "vence em -1 dia(s)"', () => {
    for (const dias of [-1, -30]) {
      const corpo = mensagem.corpo({ loja: LOJA, dias, expiraEm: '2026-11-02' });
      expect(corpo, String(dias)).toBe(
        `A validade informada para o token da Loja Integrada da loja ${LOJA} já passou ` +
          `(02/11/2026). ${VENCIDO}`,
      );
      expect(corpo, String(dias)).not.toContain(String(dias));
    }
  });

  it('formats the date by splitting the string — no time-zone shift to the day before', () => {
    // `new Date('2026-01-01')` is UTC midnight: rendered in São Paulo it would
    // read 31/12/2025. The split cannot move a day.
    expect(mensagem.corpo({ loja: LOJA, dias: 5, expiraEm: '2026-01-01' })).toContain(
      '(01/01/2026)',
    );
  });

  it('omits a missing or malformed date rather than printing it raw', () => {
    for (const expiraEm of [undefined, '2026-11-2', '02/11/2026', 20261102, '']) {
      const corpo = mensagem.corpo({
        loja: LOJA,
        dias: 12,
        ...(expiraEm === undefined ? {} : { expiraEm }),
      });
      expect(corpo, String(expiraEm)).toBe(
        `O token da Loja Integrada da loja ${LOJA} vence em 12 dia(s). ${RENOVE}`,
      );
    }
  });

  it('renders `{}` with the placeholders, never "undefined" or "NaN"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(`O token da Loja Integrada da loja — vence em — dia(s). ${RENOVE}`);
    expect(corpo).not.toContain('undefined');
    expect(corpo).not.toContain('NaN');
  });

  it('renders the producer plano as stored, with the expiry on the `prazo` field', () => {
    const prazoUs = AGORA_US + 20 * 86_400_000_000;
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.lojaIntegradaTokenExpirando,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.lojaIntegrada,
      params: { loja: LOJA, dias: 20, expiraEm: '2026-10-29' },
      urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build('int-1'), campo: null },
      prazo: prazoUs,
    });
    expect(aviso.canal).toBe(CANAL_AVISO.lojaIntegrada);
    expect(aviso.prazo).toBe(prazoUs);
    expect(aviso.urlInterna?.rota).toBe('/canais/loja-integrada/int-1');
    expect(mensagem.corpo(aviso.params)).toBe(
      `O token da Loja Integrada da loja ${LOJA} vence em 20 dia(s) (29/10/2026). ${RENOVE}`,
    );
  });

  it('is titled like its label and carries no runbook — the conta panel is the in-app fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaTokenExpirando);
    expect(mensagem.runbook).toBeUndefined();
  });
});

describe('MENSAGENS_POR_TIPO.lojaIntegradaReconexaoPendente', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaReconexaoPendente];
  const PARADA = 'A importação fica parada até salvar um token válido.';

  it('renders the conta and the HTTP status in their slots, for 401 and 403', () => {
    for (const status of [401, 403]) {
      expect(mensagem.corpo({ loja: 'Conta A', status }), String(status)).toBe(
        `A Loja Integrada recusou o token da loja Conta A (HTTP ${String(status)}). ${PARADA}`,
      );
    }
  });

  it('renders `{}` with the placeholder and no status, never "undefined"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(`A Loja Integrada recusou o token da loja —. ${PARADA}`);
    expect(corpo).not.toContain('undefined');
  });

  it('treats an empty status like a missing one: no "(HTTP —)" clause', () => {
    expect(mensagem.corpo({ loja: 'Conta A', status: '' })).toBe(
      `A Loja Integrada recusou o token da loja Conta A. ${PARADA}`,
    );
  });

  it('renders the producer plano as stored', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.lojaIntegradaReconexaoPendente,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.lojaIntegrada,
      params: { loja: 'Conta A', status: 403 },
      urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build('int-1'), campo: null },
      relogioEvento: 1_800_000_000_123_456,
    });
    expect(aviso.severidade).toBe(SEVERIDADE_AVISO.critico);
    expect(aviso.prazo).toBeNull();
    expect(mensagem.corpo(aviso.params)).toBe(
      `A Loja Integrada recusou o token da loja Conta A (HTTP 403). ${PARADA}`,
    );
  });

  it('is titled like its label, with a runbook naming the owner and the painel', () => {
    // The remedy is outside the app: only the store owner can generate or renew
    // the token. The runbook says who and where; saving it is the in-app half.
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaReconexaoPendente);
    expect(mensagem.runbook).toBe(
      'Peça ao proprietário da loja que gere um novo token ou renove o atual no painel da Loja ' +
        'Integrada (Configurações > Chave para API) e salve-o na conta, no ERP.',
    );
  });
});

/**
 * The step-3 import-stopped tipo, rendered with the params its producer (the
 * Loja Integrada order poller, PR 3-e) writes: `{ loja, motivo }`, `motivo` a
 * `MOTIVO_IMPORTACAO_PARADA_LI` CODE.
 */
describe('MENSAGENS_POR_TIPO.lojaIntegradaImportacaoParada', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaImportacaoParada];
  const FIM = 'Pedidos novos e alterados não chegam ao ERP enquanto isso não se resolver.';

  it('renders the conta and the motivo phrase in their slots', () => {
    expect(
      mensagem.corpo({ loja: 'Conta A', motivo: MOTIVO_IMPORTACAO_PARADA_LI.filtroIgnorado }),
    ).toBe(
      'Os pedidos da loja Conta A não estão sendo importados da Loja Integrada: a Loja ' +
        `Integrada ignorou o filtro de data da busca de pedidos. ${FIM}`,
    );
  });

  it('is TOTAL over the motivo codes: every one has its own phrase, never the fallback', () => {
    const frases = new Set<string>();
    for (const motivo of motivoImportacaoParadaLiSchema.options) {
      const corpo = mensagem.corpo({ loja: 'Conta A', motivo });
      expect(corpo, motivo).not.toContain('confira o registro');
      expect(corpo, motivo).not.toContain('undefined');
      expect(corpo, motivo).not.toContain(motivo);
      frases.add(corpo);
    }
    expect(frases.size).toBe(motivoImportacaoParadaLiSchema.options.length);
  });

  it('a code newer than this build, an inherited key or a missing motivo falls back', () => {
    for (const motivo of ['motivo-do-futuro', 'toString', '', 7]) {
      expect(mensagem.corpo({ loja: 'Conta A', motivo }), String(motivo)).toBe(
        'Os pedidos da loja Conta A não estão sendo importados da Loja Integrada: confira o ' +
          `registro da varredura de pedidos. ${FIM}`,
      );
    }
    expect(mensagem.corpo({})).toBe(
      'Os pedidos da loja — não estão sendo importados da Loja Integrada: confira o registro ' +
        `da varredura de pedidos. ${FIM}`,
    );
  });

  it('renders the producer plano as stored', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.lojaIntegradaImportacaoParada,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.lojaIntegrada,
      params: { loja: 'Conta A', motivo: MOTIVO_IMPORTACAO_PARADA_LI.credencialAusente },
      urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build('int-1'), campo: null },
      relogioEvento: 1_800_000_000_654_321,
    });
    expect(aviso.severidade).toBe(SEVERIDADE_AVISO.critico);
    expect(aviso.urlInterna?.rota).toBe('/canais/loja-integrada/int-1');
    expect(mensagem.corpo(aviso.params)).toBe(
      'Os pedidos da loja Conta A não estão sendo importados da Loja Integrada: a conta está ' +
        `ativa, mas não tem token salvo. ${FIM}`,
    );
  });

  it('is titled like its label, with a runbook for the motivos the app cannot fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaImportacaoParada);
    expect(mensagem.runbook).toContain('salve um token válido na conta');
    expect(mensagem.runbook).toContain('registro da varredura de pedidos');
  });
});

/**
 * The four order-import tipos of Loja Integrada steps 5–6, rendered with the
 * params their producer (the importer, PR 5-c) writes: `{ loja, pedido, codigo }`,
 * `{ loja, pedido, motivo }`, `{ loja, pedido }` and
 * `{ loja, formaEnvio, chave, motivo }`.
 */
describe('MENSAGENS_POR_TIPO.lojaIntegradaSituacaoDesconhecida', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaSituacaoDesconhecida];

  it('renders the order, the conta and the unknown codigo in their slots', () => {
    expect(mensagem.corpo({ loja: 'Conta A', pedido: '165', codigo: 'situacao_nova' })).toBe(
      'O pedido 165 da loja Conta A chegou da Loja Integrada com a situação "situacao_nova", ' +
        'que o ERP não conhece. O pedido foi importado e ficou marcado com um erro até a ' +
        'situação ser reconhecida — confira-o no painel da Loja Integrada. O aviso se encerra ' +
        'quando o pedido voltar com uma situação conhecida.',
    );
  });

  it('renders `{}` with placeholders, never "undefined"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toContain('O pedido — da loja —');
    expect(corpo).toContain('"—"');
    expect(corpo).not.toContain('undefined');
  });

  it('is titled like its label, with a runbook naming the shared table — the fix is code', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaSituacaoDesconhecida);
    expect(mensagem.runbook).toContain('situacaoPedidoLojaIntegrada.ts');
  });
});

describe('MENSAGENS_POR_TIPO.lojaIntegradaPedidoContestado', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaPedidoContestado];
  const GATES =
    'O checkout e a compra de etiqueta no Melhor Envio são recusados enquanto a Loja Integrada ' +
    'mostrar o pedido contestado ou este aviso estiver aberto. A reimpressão da etiqueta e a ' +
    'etiqueta genérica só prosseguem depois que o operador confirmar que está ciente do risco.';
  const MANTIDO = 'O ERP manteve o estado e o pagamento do pedido';

  it('a dispute: the phrase, what the gates do, and how it closes', () => {
    // The resolver closes the row on ANY later import that does not raise it —
    // a refund before the stock left included — so the sentence names the one
    // case that keeps it open instead of promising "a non-contest situação".
    expect(
      mensagem.corpo({
        loja: 'Conta A',
        pedido: '165',
        motivo: MOTIVO_PEDIDO_CONTESTADO_LI.disputa,
      }),
    ).toBe(
      'O pedido 165 da loja Conta A está contestado na Loja Integrada: o pagamento está em ' +
        `disputa. ${GATES} O aviso se encerra quando a Loja Integrada tirar o pedido ` +
        'da disputa (por exemplo, pago de novo ou cancelado); se o pagamento for devolvido ' +
        'depois que o estoque do pedido já saiu, o aviso continua aberto, agora como devolução.',
    );
  });

  it('every refund-type motivo says the estado and payment were KEPT, and that it is final', () => {
    for (const motivo of [
      MOTIVO_PEDIDO_CONTESTADO_LI.chargeback,
      MOTIVO_PEDIDO_CONTESTADO_LI.devolvido,
      MOTIVO_PEDIDO_CONTESTADO_LI.devolvidoSemRetorno,
    ]) {
      const corpo = mensagem.corpo({ loja: 'Conta A', pedido: '165', motivo });
      expect(corpo, motivo).toContain(GATES);
      expect(corpo, motivo).toContain(MANTIDO);
      expect(corpo, motivo).toContain('é final na Loja Integrada');
    }
    // Near-miss: the dispute is a hold, not a refund — nothing was "kept" there.
    expect(mensagem.corpo({ motivo: MOTIVO_PEDIDO_CONTESTADO_LI.disputa })).not.toContain(MANTIDO);
  });

  it('is TOTAL over the motivo codes: every one has its own phrase, never the fallback', () => {
    const frases = new Set<string>();
    for (const motivo of motivoPedidoContestadoLiSchema.options) {
      const corpo = mensagem.corpo({ loja: 'Conta A', pedido: '165', motivo });
      expect(corpo, motivo).not.toContain('o pagamento foi contestado.');
      expect(corpo, motivo).not.toContain('undefined');
      frases.add(corpo);
    }
    expect(frases.size).toBe(motivoPedidoContestadoLiSchema.options.length);
  });

  it('a newer code, an inherited key or a missing motivo falls back — still saying what the gates do', () => {
    for (const motivo of ['motivo-do-futuro', 'toString', '', 3]) {
      const corpo = mensagem.corpo({ loja: 'Conta A', pedido: '165', motivo });
      expect(corpo, String(motivo)).toContain('o pagamento foi contestado.');
      expect(corpo, String(motivo)).toContain(GATES);
    }
    expect(mensagem.corpo({})).not.toContain('undefined');
  });

  /**
   * The wording is a CLAIM about the paid re-check's gates (master plan step 15), so it
   * is pinned against the gates' own decision tables rather than against
   * itself: a contested order — read live from the store, or the open aviso
   * the backend falls back to when it cannot read — is REFUSED by the hard
   * gates (the checkout save, the Melhor Envio buy) and ACKNOWLEDGED at the
   * soft ones (a reprint, a generic label). A table that changed under the
   * sentence would red here instead of leaving an aviso that promises a hold
   * that is not there, or denies one that is.
   */
  it('⭐ pinned against the gates: refused at the checkout and the buy, acknowledged at a reprint and a generic label', () => {
    const resposta = (r: RespostaConferenciaPagamentoLi): ConferenciaPagamentoLi => ({
      tipo: 'resposta',
      pedidoId: PEDIDO_ID,
      resposta: r,
      recebidoEm: 0,
    });
    const contestados = [
      resposta({
        aplicavel: true,
        fonte: 'erp',
        veredito: 'contestado',
        codigo: null,
        motivoContestacao: MOTIVO_PEDIDO_CONTESTADO_LI.disputa,
        conferidoEmMs: null,
        correlationId: null,
      }),
      ...[
        CODIGO_SITUACAO_LI.pagamentoEmDisputa,
        CODIGO_SITUACAO_LI.pagamentoDevolvido,
        CODIGO_SITUACAO_LI.pedidoChargeback,
        CODIGO_SITUACAO_LI.pagamentoDevolvidoSemRetorno,
      ].map((codigo) =>
        resposta({
          aplicavel: true,
          fonte: 'loja',
          // What the route answers live for the codigo — never `contestado`,
          // which only the ERP mirror carries.
          veredito: veredictoDoCodigoLi(codigo) as 'pago' | 'nao-pago' | 'desconhecido',
          codigo,
          motivoContestacao: null,
          conferidoEmMs: 1_790_000_000_000,
          correlationId: null,
        }),
      ),
    ];
    for (const d of contestados) {
      const rotulo = d.tipo === 'resposta' && d.resposta.aplicavel ? String(d.resposta.codigo) : '';
      expect(decidirConferenciaPagamentoLi(d).acao, rotulo).toBe('bloquear');
      expect(decidirConferenciaImpressaoLi(d).acao, rotulo).toBe('ciente');
    }
    expect(mensagem.corpo({ motivo: MOTIVO_PEDIDO_CONTESTADO_LI.disputa })).toContain(GATES);
  });

  it('⚠️ NEAR-MISS: the old "does not block" sentence is gone from every motivo', () => {
    for (const motivo of [...motivoPedidoContestadoLiSchema.options, 'motivo-do-futuro']) {
      expect(mensagem.corpo({ motivo }), motivo).not.toContain('NÃO fica bloqueado');
    }
  });

  it('renders the producer plano as stored', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.lojaIntegradaPedidoContestado,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.lojaIntegrada,
      params: { loja: 'Conta A', pedido: '165', motivo: MOTIVO_PEDIDO_CONTESTADO_LI.chargeback },
      motivo: MOTIVO_PEDIDO_CONTESTADO_LI.chargeback,
      urlInterna: { rota: ROTAS_AVISO.pedido.build(PEDIDO_ID), campo: null },
      relogioEvento: 1_789_000_000_123_456,
    });
    expect(aviso.urlInterna?.rota).toBe(`/pedidos/${PEDIDO_ID}/editar`);
    expect(mensagem.corpo(aviso.params)).toContain('(chargeback)');
  });

  it('is titled like its label and carries no runbook — the pedido is the fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaPedidoContestado);
    expect(mensagem.runbook).toBeUndefined();
  });
});

/**
 * The four Amazon tipos (step 2), rendered with the params their producers
 * write (`apps/amazon/lib/amazon/avisos/avisos.ts`, step 2 PR b):
 *
 * - reconexão `{ loja, status }` — `status` a NUMBER, the LWA code in `motivo`;
 * - reautorização `{ loja, dias, expiraEm }` — `dias` a NUMBER of São Paulo
 *   civil days, `expiraEm` a `YYYY-MM-DD` civil date;
 * - app-secret expiry `{ dias, expiraEm }`, BOTH absent when the date is
 *   unrecorded;
 * - app-secret refusal `{}`, the LWA code in `motivo`.
 */
const REAUTORIZE_AMAZON =
  'Reautorize pelo painel de conexão da conta, no ERP — o botão de reautorizar do Seller ' +
  'Central não é suportado.';

describe('MENSAGENS_POR_TIPO.amazonReconexaoPendente', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.amazonReconexaoPendente];
  const PARADA = 'A integração desta conta fica parada até ela ser reautorizada.';

  it('renders the conta and the HTTP status in their slots', () => {
    for (const status of [400, 401, 403]) {
      expect(mensagem.corpo({ loja: 'Conta A', status }), String(status)).toBe(
        `A Amazon recusou a autorização da conta Conta A (HTTP ${String(status)}). ${PARADA} ` +
          REAUTORIZE_AMAZON,
      );
    }
  });

  it('renders `{}` with the placeholder and no status clause, never "undefined"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(`A Amazon recusou a autorização da conta —. ${PARADA} ${REAUTORIZE_AMAZON}`);
    expect(corpo).not.toContain('undefined');
    expect(corpo).not.toContain('HTTP');
  });

  it('treats an empty status like a missing one: no "(HTTP —)" clause', () => {
    expect(mensagem.corpo({ loja: 'Conta A', status: '' })).toBe(
      `A Amazon recusou a autorização da conta Conta A. ${PARADA} ${REAUTORIZE_AMAZON}`,
    );
  });

  it('points at the ERP, never at Seller Central’s own reauthorize button', () => {
    const corpo = mensagem.corpo({ loja: 'Conta A', status: 400 });
    expect(corpo).toContain('no ERP');
    expect(corpo).toContain('Seller Central não é suportado');
  });

  it('renders the producer plano as stored', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.amazonReconexaoPendente,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.amazon,
      params: { loja: 'Conta A', status: 400 },
      motivo: 'invalid_grant',
      urlInterna: { rota: ROTAS_AVISO.canalAmazon.build('int-1'), campo: null },
      relogioEvento: 1_800_000_000_123_456,
    });
    expect(aviso.canal).toBe(CANAL_AVISO.amazon);
    expect(aviso.urlInterna?.rota).toBe('/canais/amazon/int-1');
    expect(mensagem.corpo(aviso.params)).toBe(
      `A Amazon recusou a autorização da conta Conta A (HTTP 400). ${PARADA} ${REAUTORIZE_AMAZON}`,
    );
  });

  it('is titled like its label and carries no runbook — the connect panel is the in-app fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.amazonReconexaoPendente);
    expect(mensagem.runbook).toBeUndefined();
  });
});

describe('MENSAGENS_POR_TIPO.amazonReautorizacaoExpirando', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.amazonReautorizacaoExpirando];
  const LOJA = 'Conta A';

  it('renders the conta, the days and the date (DD/MM/AAAA) in their slots', () => {
    expect(mensagem.corpo({ loja: LOJA, dias: 30, expiraEm: '2027-10-15' })).toBe(
      `A autorização da Amazon da conta ${LOJA} vence em 30 dia(s) (15/10/2027). ` +
        REAUTORIZE_AMAZON,
    );
  });

  it('says "vence hoje" at zero days, and keeps one day apart from it', () => {
    expect(mensagem.corpo({ loja: LOJA, dias: 0, expiraEm: '2027-10-15' })).toBe(
      `A autorização da Amazon da conta ${LOJA} vence hoje (15/10/2027). ${REAUTORIZE_AMAZON}`,
    );
    expect(mensagem.corpo({ loja: LOJA, dias: 1, expiraEm: '2027-10-15' })).toBe(
      `A autorização da Amazon da conta ${LOJA} vence em 1 dia(s) (15/10/2027). ` +
        REAUTORIZE_AMAZON,
    );
  });

  it('says the 365 days have passed at negative days — never "vence em -1 dia(s)"', () => {
    for (const dias of [-1, -30]) {
      const corpo = mensagem.corpo({ loja: LOJA, dias, expiraEm: '2027-10-15' });
      expect(corpo, String(dias)).toBe(
        `O prazo de 365 dias da autorização da Amazon da conta ${LOJA} já passou (15/10/2027), ` +
          `e a Amazon pode recusá-la a qualquer momento. ${REAUTORIZE_AMAZON}`,
      );
      expect(corpo, String(dias)).not.toContain(String(dias));
    }
  });

  it('formats the date by splitting the string — no time-zone shift to the day before', () => {
    // `new Date('2027-01-01')` is UTC midnight: rendered in São Paulo it would
    // read 31/12/2026. The split cannot move a day.
    expect(mensagem.corpo({ loja: LOJA, dias: 5, expiraEm: '2027-01-01' })).toContain(
      '(01/01/2027)',
    );
  });

  it('omits a missing or malformed date rather than printing it raw', () => {
    for (const expiraEm of [undefined, '2027-10-1', '15/10/2027', 20271015, '']) {
      const corpo = mensagem.corpo({
        loja: LOJA,
        dias: 12,
        ...(expiraEm === undefined ? {} : { expiraEm }),
      });
      expect(corpo, String(expiraEm)).toBe(
        `A autorização da Amazon da conta ${LOJA} vence em 12 dia(s). ${REAUTORIZE_AMAZON}`,
      );
    }
  });

  it('renders `{}` with the placeholders, never "undefined" or "NaN"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(
      `A autorização da Amazon da conta — vence em — dia(s). ${REAUTORIZE_AMAZON}`,
    );
    expect(corpo).not.toContain('undefined');
    expect(corpo).not.toContain('NaN');
  });

  it('renders the producer plano as stored, with the date on the `prazo` field', () => {
    const prazoUs = AGORA_US + 29 * 86_400_000_000;
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.amazonReautorizacaoExpirando,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.amazon,
      params: { loja: LOJA, dias: 29, expiraEm: '2025-11-07' },
      urlInterna: { rota: ROTAS_AVISO.canalAmazon.build('int-1'), campo: null },
      prazo: prazoUs,
    });
    expect(aviso.prazo).toBe(prazoUs);
    expect(aviso.relogioEvento).toBeNull();
    expect(mensagem.corpo(aviso.params)).toBe(
      `A autorização da Amazon da conta ${LOJA} vence em 29 dia(s) (07/11/2025). ` +
        REAUTORIZE_AMAZON,
    );
  });

  it('is titled like its label and carries no runbook — the connect panel is the in-app fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.amazonReautorizacaoExpirando);
    expect(mensagem.runbook).toBeUndefined();
  });
});

describe('MENSAGENS_POR_TIPO.lojaIntegradaPedidoHub', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaPedidoHub];

  it('says the order was NOT imported, and why', () => {
    const corpo = mensagem.corpo({ loja: 'Conta A', pedido: '165' });
    expect(corpo).toContain('O pedido 165 da loja Conta A chegou à Loja Integrada por um hub');
    expect(corpo).toContain('não foi importado');
    expect(mensagem.corpo({})).not.toContain('undefined');
  });

  it('is titled like its label, with a runbook — the decision is outside the app', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaPedidoHub);
    expect(mensagem.runbook).toContain('não são importados');
  });
});

describe('MENSAGENS_POR_TIPO.lojaIntegradaFreteNaoSuportado', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaFreteNaoSuportado];

  it('renders the method, the conta and the motivo, and points at the mapping tab', () => {
    expect(
      mensagem.corpo({
        loja: 'Conta A',
        formaEnvio: 'Envio X - pac',
        chave: '1---PAC',
        motivo: MOTIVO_FRETE_NAO_SUPORTADO_LI.alvoInativo,
      }),
    ).toBe(
      'A forma de envio Envio X - pac da loja Conta A não pôde ser usada na importação de ' +
        'pedidos: o frete para o qual ela está mapeada está inativo. Os pedidos com ela foram ' +
        'importados com o frete da própria Loja Integrada, e o mapeamento é conferido de novo ' +
        'na hora da etiqueta. Revise o mapeamento na aba Mapeamento do Frete da conta; o aviso ' +
        'se encerra quando um pedido com essa forma de envio for importado depois da correção.',
    );
  });

  it('is TOTAL over the motivo codes, and falls back for anything else', () => {
    const frases = new Set<string>();
    for (const motivo of motivoFreteNaoSuportadoLiSchema.options) {
      const corpo = mensagem.corpo({ loja: 'Conta A', formaEnvio: 'X', motivo });
      expect(corpo, motivo).not.toContain('não pode ser usado.');
      frases.add(corpo);
    }
    expect(frases.size).toBe(motivoFreteNaoSuportadoLiSchema.options.length);
    for (const motivo of ['fob', 'toString', '']) {
      expect(mensagem.corpo({ motivo }), motivo).toContain('não pode ser usado.');
    }
  });

  it('renders the producer plano as stored, routed to the conta page', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.lojaIntegradaFreteNaoSuportado,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.lojaIntegrada,
      params: {
        loja: 'Conta A',
        formaEnvio: 'Envio X - pac',
        chave: '1---PAC',
        motivo: MOTIVO_FRETE_NAO_SUPORTADO_LI.tipoNaoSuportado,
      },
      urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build('int-1'), campo: null },
      relogioEvento: 1_789_000_000_000_001,
    });
    expect(aviso.urlInterna?.rota).toBe('/canais/loja-integrada/int-1');
    expect(mensagem.corpo(aviso.params)).toContain(
      'ela está mapeada para um tipo de frete que a importação não usa: mapeie-a para Melhor ' +
        'Envio, motoboy ou retirada na loja — ou para FOB ou outros, que a etiqueta resolve',
    );
  });

  it('`tipo-nao-suportado` names FOB and outros as a valid fix — a deliberate mapping raises no aviso', () => {
    // The import routes Melhor Envio, motoboy and retirada; a FOB/outros row is
    // routed at label time and resolves the aviso. A sentence that listed only
    // the first three would send the operator away from a correct mapping.
    const corpo = mensagem.corpo({
      loja: 'Conta A',
      formaEnvio: 'X',
      motivo: MOTIVO_FRETE_NAO_SUPORTADO_LI.tipoNaoSuportado,
    });
    expect(corpo).toContain('FOB ou outros');
    expect(corpo).not.toContain('só Melhor Envio');
  });

  it('is titled like its label and carries no runbook — the mapping tab is the fix', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaFreteNaoSuportado);
    expect(mensagem.runbook).toBeUndefined();
  });
});

/**
 * The reversal-after-the-label tipo (step 5, owner decision 2026-10-19),
 * rendered with the params its producer (the importer) writes:
 * `{ loja, pedido, motivo }`, `motivo` a `MOTIVO_REVERSAO_COM_ETIQUETA_LI` CODE.
 */
describe('MENSAGENS_POR_TIPO.lojaIntegradaReversaoComEtiqueta', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaReversaoComEtiqueta];
  const ACAO =
    'O ERP aplicou a situação ao pedido como de costume, mas não cancela a etiqueta nem a ' +
    'NF-e: cancele a etiqueta no Melhor Envio e a NF-e do pedido, se ela já foi emitida, antes ' +
    'que o pacote seja despachado.';
  const FIM =
    'Essa situação é final na Loja Integrada, então o aviso só se encerra se o pedido for ' +
    'reaberto no painel da loja.';

  it('a cancellation: the phrase, what to cancel, and why it does not close by itself', () => {
    expect(
      mensagem.corpo({
        loja: 'Conta A',
        pedido: '165',
        motivo: MOTIVO_REVERSAO_COM_ETIQUETA_LI.cancelado,
      }),
    ).toBe(
      'O pedido 165 da loja Conta A foi cancelado na Loja Integrada depois que a etiqueta dele ' +
        `já tinha sido comprada. ${ACAO} ${FIM}`,
    );
  });

  it('is TOTAL over the motivo codes: each its own phrase, never the fallback', () => {
    const frases = new Set<string>();
    for (const motivo of motivoReversaoComEtiquetaLiSchema.options) {
      const corpo = mensagem.corpo({ loja: 'Conta A', pedido: '165', motivo });
      expect(corpo, motivo).not.toContain('foi revertido');
      expect(corpo, motivo).toContain(ACAO);
      frases.add(corpo);
    }
    expect(frases.size).toBe(motivoReversaoComEtiquetaLiSchema.options.length);
  });

  it('a code newer than this build, an inherited key or a missing motivo falls back to the neutral phrase', () => {
    for (const motivo of ['motivo-do-futuro', 'toString', '', 7]) {
      expect(mensagem.corpo({ loja: 'Conta A', pedido: '165', motivo }), String(motivo)).toBe(
        'O pedido 165 da loja Conta A foi revertido na Loja Integrada depois que a etiqueta dele ' +
          `já tinha sido comprada. ${ACAO} ${FIM}`,
      );
    }
    expect(mensagem.corpo({})).not.toContain('undefined');
  });

  it('is titled like its label, with a runbook naming both cancellations', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaReversaoComEtiqueta);
    expect(mensagem.runbook).toBe(
      'Cancele a etiqueta no painel do Melhor Envio. Se a NF-e do pedido já foi emitida, ' +
        'cancele-a pelo ERP dentro do prazo de cancelamento da SEFAZ.',
    );
  });
});

/**
 * The paid-order-without-an-address tipo (step 5, owner decision 2026-10-19),
 * rendered with the params its producer (the notification pipeline's exhaustion
 * signal) writes: `{ loja, pedido }`.
 */
describe('MENSAGENS_POR_TIPO.lojaIntegradaPedidoPagoSemEndereco', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaPedidoPagoSemEndereco];

  it('says the PAID order could not be imported WITH its delivery endereço, why (no usable CEP — never an "invalid" one), that it was retried before the aviso opened, and the three ways it closes: the endereço, a pickup, or no longer paid (owner decision, 2026-10-20)', () => {
    const corpo = mensagem.corpo({ loja: 'Conta A', pedido: '165' });
    expect(corpo).toBe(
      'O pedido 165 da loja Conta A está pago na Loja Integrada, mas chegou sem um CEP de ' +
        'entrega utilizável e por isso não pôde ser importado com o endereço de entrega: sem ' +
        'endereço não há como comprar a etiqueta. A importação tentou de novo por algumas ' +
        'horas antes de abrir este aviso. O aviso se encerra quando o pedido tiver o endereço ' +
        'de entrega, virar retirada na loja ou deixar de estar pago.',
    );
    // True before AND after a later import with an invalid CEP, which lands the pedido
    // with no endereço and leaves the aviso open: the body never says the pedido is missing
    // from the ERP, nor that the importer stopped for good.
    expect(corpo).not.toContain('não entrou no ERP');
    expect(corpo).not.toContain('e parou');
    // Owner decision, 2026-10-20: an import alone no longer closes it (an invalid CEP keeps it open).
    expect(corpo).not.toContain('quando o pedido for importado');
    // Owner decision, 2026-10-20: an invalid CEP is not refused, so the wording never blames one.
    expect(corpo).not.toContain('válido');
  });

  it('renders `{}` with placeholders, never "undefined"', () => {
    const corpo = mensagem.corpo({});
    expect(corpo).toContain('O pedido — da loja —');
    expect(corpo).not.toContain('undefined');
  });

  it('renders the producer plano as stored: critico, routed to the conta page', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.lojaIntegradaPedidoPagoSemEndereco,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.lojaIntegrada,
      params: { loja: 'Conta A', pedido: '165' },
      urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build('int-1'), campo: null },
      relogioEvento: 1_789_000_000_000_001,
    });
    expect(aviso.severidade).toBe(SEVERIDADE_AVISO.critico);
    expect(aviso.urlInterna?.rota).toBe('/canais/loja-integrada/int-1');
    expect(mensagem.corpo(aviso.params)).toContain('O pedido 165 da loja Conta A está pago');
  });

  it('is titled like its label, with a runbook — the fix is in the Loja Integrada painel, a pickup is mapped to an ACTIVE one, the aviso stays OPEN until the pedido has its delivery endereço or is no longer paid (owner decision, 2026-10-20), and while it stays open: check the CEP has 8 digits, then a developer', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaPedidoPagoSemEndereco);
    expect(mensagem.runbook).toBe(
      'Preencha o endereço de entrega do pedido no painel da Loja Integrada; a alteração deve ' +
        'trazer o pedido de volta à importação. Se ele for de retirada na loja, mapeie antes a ' +
        'forma de envio dele para uma retirada na loja ativa na aba Mapeamento do Frete da conta ' +
        'e depois altere o pedido no painel. O aviso fica aberto até o pedido ter o endereço de ' +
        'entrega (o de retirada na loja não precisa dele) ou deixar de estar pago. Se o aviso ' +
        'continuar aberto depois da alteração, confira no painel se o CEP tem 8 dígitos; se ' +
        'tiver, peça a um desenvolvedor que confira a notificação estacionada desse pedido.',
    );
    // An unreadable CEP no longer closes the aviso, so the runbook no longer says it does.
    expect(mensagem.runbook).not.toContain('não consegue ler');
    expect(mensagem.runbook).not.toContain('quando o aviso se encerrar');
    expect(mensagem.runbook).toContain(
      'O aviso fica aberto até o pedido ter o endereço de entrega',
    );
  });
});

describe('MENSAGENS_POR_TIPO.amazonSegredoLwaExpirando', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.amazonSegredoLwaExpirando];
  const PARA = 'Sem a troca, a integração de todas as contas Amazon para.';
  const SEM_DATA =
    'A data de vencimento do segredo do aplicativo da Amazon (client secret do LWA) não está ' +
    'registrada, ou o valor registrado não é uma data válida no formato AAAA-MM-DD, então o ' +
    'ERP não consegue avisar antes de ele vencer. Quando ele vence, a integração de todas as ' +
    'contas Amazon para.';

  it('renders the days and the date (DD/MM/AAAA) in their slots', () => {
    expect(mensagem.corpo({ dias: 30, expiraEm: '2027-04-13' })).toBe(
      `O segredo do aplicativo da Amazon (client secret do LWA) vence em 30 dia(s) (13/04/2027). ${PARA}`,
    );
  });

  it('says "vence hoje" at zero days', () => {
    expect(mensagem.corpo({ dias: 0, expiraEm: '2027-04-13' })).toBe(
      `O segredo do aplicativo da Amazon (client secret do LWA) vence hoje (13/04/2027). ${PARA}`,
    );
  });

  it('says the recorded date has passed at negative days — and names both explanations', () => {
    for (const dias of [-1, -10]) {
      const corpo = mensagem.corpo({ dias, expiraEm: '2027-04-13' });
      expect(corpo, String(dias)).toBe(
        'A data registrada para o vencimento do segredo do aplicativo da Amazon já passou ' +
          '(13/04/2027). Se o segredo não foi trocado, a Amazon passa a recusá-lo e a integração ' +
          'de todas as contas Amazon para; se foi, falta registrar a nova data.',
      );
      expect(corpo, String(dias)).not.toContain(String(dias));
    }
  });

  it('has its OWN sentence when the date is unrecorded or invalid — `{}` is both cases', () => {
    // The producer raises the aviso with NEITHER param when
    // `AMAZON_LWA_SEGREDO_EXPIRA_EM` is unset or invalid: the sentence must say
    // the deadline is unknown, never print "vence em — dia(s)" — and, since the
    // two causes look the same here, it must name BOTH, so an operator whose
    // value is merely mis-typed is not told that nothing is recorded.
    const corpo = mensagem.corpo({});
    expect(corpo).toBe(SEM_DATA);
    expect(corpo).toContain('não está registrada');
    expect(corpo).toContain('não é uma data válida no formato AAAA-MM-DD');
    expect(corpo).not.toContain('—');
    expect(corpo).not.toContain('undefined');
    expect(corpo).not.toContain('NaN');
  });

  it('near-miss: only ONE param absent is not "unrecorded" — the known-date sentence keeps the other', () => {
    expect(mensagem.corpo({ dias: 12 })).toBe(
      `O segredo do aplicativo da Amazon (client secret do LWA) vence em 12 dia(s). ${PARA}`,
    );
    expect(mensagem.corpo({ expiraEm: '2027-04-13' })).toBe(
      `O segredo do aplicativo da Amazon (client secret do LWA) vence em — dia(s) (13/04/2027). ${PARA}`,
    );
  });

  it('renders both producer planos as stored: the dated one and the unrecorded one', () => {
    const comData = comoArmazenado({
      tipo: TIPO_AVISO.amazonSegredoLwaExpirando,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.amazon,
      params: { dias: 20, expiraEm: '2025-10-29' },
      urlInterna: { rota: ROTAS_AVISO.canalAmazonLista.build(), campo: null },
      prazo: AGORA_US + 20 * 86_400_000_000,
    });
    expect(comData.urlInterna?.rota).toBe('/canais/amazon');
    expect(mensagem.corpo(comData.params)).toBe(
      `O segredo do aplicativo da Amazon (client secret do LWA) vence em 20 dia(s) (29/10/2025). ${PARA}`,
    );
    const semData = comoArmazenado({
      tipo: TIPO_AVISO.amazonSegredoLwaExpirando,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.amazon,
      urlInterna: { rota: ROTAS_AVISO.canalAmazonLista.build(), campo: null },
    });
    expect(semData.prazo).toBeNull();
    expect(mensagem.corpo(semData.params)).toBe(SEM_DATA);
  });

  it('is titled like its label, with a runbook: the fix is a deploy, not an in-app action', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.amazonSegredoLwaExpirando);
    expect(mensagem.runbook).toContain('AMAZON_LWA_CLIENT_SECRET');
    expect(mensagem.runbook).toContain('AMAZON_LWA_SEGREDO_EXPIRA_EM');
    expect(mensagem.runbook).toContain('MESMA implantação');
  });

  it('runbook: recording the CURRENT secret’s date comes before — and without — rotating', () => {
    // The no-date body covers an unset AND a mis-typed value; rotating is the
    // riskiest step on this channel, so the runbook must first offer the fix
    // that needs no new secret.
    const runbook = mensagem.runbook ?? '';
    const registrar = runbook.indexOf('segredo ATUAL');
    const gerar = runbook.indexOf('gere um novo client secret');
    expect(registrar).toBeGreaterThan(-1);
    expect(runbook).toContain('sem gerar outro segredo');
    expect(gerar).toBeGreaterThan(registrar);
  });
});

describe('MENSAGENS_POR_TIPO.amazonSegredoLwaRecusado', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.amazonSegredoLwaRecusado];
  const CORPO =
    'A Amazon recusou as credenciais do aplicativo (client secret do LWA). Nenhuma conta Amazon ' +
    'consegue renovar o acesso até isso ser corrigido — as contas não precisam ser reconectadas.';

  it('renders one fixed sentence — the tipo has no params', () => {
    expect(mensagem.corpo({})).toBe(CORPO);
    expect(mensagem.corpo({ loja: 'ignorado', status: 401 })).toBe(CORPO);
  });

  it('renders the producer plano as stored', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.amazonSegredoLwaRecusado,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.amazon,
      motivo: 'invalid_client',
      urlInterna: { rota: ROTAS_AVISO.canalAmazonLista.build(), campo: null },
    });
    expect(aviso.params).toEqual({});
    expect(aviso.relogioEvento).toBeNull();
    expect(mensagem.corpo(aviso.params)).toBe(CORPO);
  });

  it('is titled like its label, with a runbook naming the two variables to check', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.amazonSegredoLwaRecusado);
    expect(mensagem.runbook).toContain('AMAZON_LWA_CLIENT_ID');
    expect(mensagem.runbook).toContain('AMAZON_LWA_CLIENT_SECRET');
  });

  it('runbook: says where each half lives — only the secret is in Secret Manager', () => {
    expect(mensagem.runbook).toContain('AMAZON_LWA_CLIENT_ID (variável de ambiente do backend)');
    expect(mensagem.runbook).toContain('AMAZON_LWA_CLIENT_SECRET (Secret Manager)');
    expect(mensagem.runbook).not.toContain('AMAZON_LWA_CLIENT_ID e AMAZON_LWA_CLIENT_SECRET');
  });
});

/**
 * The step-4 import-stopped tipo of Amazon, rendered with the params its producer
 * (the backstop poll, `apps/amazon/lib/amazon/pedidos/pollPedidos.ts`, PR 4-a)
 * writes: `{ loja, motivo }`, `motivo` a `MOTIVO_IMPORTACAO_PARADA_AMAZON` CODE.
 */
describe('MENSAGENS_POR_TIPO.amazonImportacaoParada', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.amazonImportacaoParada];
  const FIM =
    'Pedidos cuja notificação da Amazon não chegar ficam fora do ERP enquanto isso não se resolver.';

  it('renders the conta and the motivo phrase in their slots', () => {
    expect(
      mensagem.corpo({
        loja: 'Conta A',
        motivo: MOTIVO_IMPORTACAO_PARADA_AMAZON.vendedorDuplicado,
      }),
    ).toBe(
      'A varredura de pedidos da Amazon parou para a conta Conta A: mais de uma conta ativa do ' +
        'ERP está ligada ao mesmo vendedor da Amazon, e nenhuma delas é lida para não importar ' +
        `cada pedido duas vezes. ${FIM}`,
    );
  });

  it('is TOTAL over the motivo codes: every one has its own phrase, never the fallback', () => {
    const frases = new Set<string>();
    for (const motivo of motivoImportacaoParadaAmazonSchema.options) {
      const corpo = mensagem.corpo({ loja: 'Conta A', motivo });
      expect(corpo, motivo).not.toContain('confira o registro');
      expect(corpo, motivo).not.toContain('undefined');
      expect(corpo, motivo).not.toContain(motivo);
      frases.add(corpo);
    }
    expect(frases.size).toBe(motivoImportacaoParadaAmazonSchema.options.length);
  });

  it('a code newer than this build, a Loja Integrada code, an inherited key or a missing motivo falls back', () => {
    for (const motivo of [
      'motivo-do-futuro',
      MOTIVO_IMPORTACAO_PARADA_LI.janelaInstavel,
      'toString',
      '',
      7,
    ]) {
      expect(mensagem.corpo({ loja: 'Conta A', motivo }), String(motivo)).toBe(
        'A varredura de pedidos da Amazon parou para a conta Conta A: confira o registro da ' +
          `varredura de pedidos. ${FIM}`,
      );
    }
    expect(mensagem.corpo({})).toBe(
      'A varredura de pedidos da Amazon parou para a conta —: confira o registro da varredura ' +
        `de pedidos. ${FIM}`,
    );
  });

  it('renders the producer plano as stored', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.amazonImportacaoParada,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.amazon,
      params: { loja: 'Conta A', motivo: MOTIVO_IMPORTACAO_PARADA_AMAZON.semPermissao },
      urlInterna: { rota: ROTAS_AVISO.canalAmazon.build('int-1'), campo: null },
      relogioEvento: 1_800_000_000_654_321,
    });
    expect(aviso.severidade).toBe(SEVERIDADE_AVISO.critico);
    expect(aviso.urlInterna?.rota).toBe('/canais/amazon/int-1');
    expect(mensagem.corpo(aviso.params)).toBe(
      'A varredura de pedidos da Amazon parou para a conta Conta A: a Amazon negou acesso à ' +
        'lista de pedidos mesmo com um token renovado (falta permissão de pedidos ao aplicativo ' +
        `ou à autorização da conta). ${FIM}`,
    );
  });

  it('is titled like its label, with a runbook for every remedy outside the poll', () => {
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.amazonImportacaoParada);
    expect(mensagem.runbook).toContain('reconecte a conta pelo painel de conexão da conta');
    // A stored seller id outside its grammar has the credential's remedy.
    expect(mensagem.runbook).toContain('o vendedor gravado na conta, reconecte a conta');
    expect(mensagem.runbook).toContain('desative a que sobra');
    expect(mensagem.runbook).toContain('AMAZON_POLL_LOOKBACK_H');
    expect(mensagem.runbook).toContain('registro da varredura de pedidos');
  });
});

/**
 * The two Amazon tipos (steps 5, 7 and 12), rendered with the params their
 * producers (the order import of `apps/amazon` and, from step 12, its stock
 * sync, both through `lib/amazon/avisos/avisos.ts`) write: per pedido
 * `{ pedido, motivo }` (Amazon's order id and a `MOTIVO_PEDIDO_AMAZON` CODE),
 * per conta `{ motivo }` (a `MOTIVO_CONTA_AMAZON` CODE). No other value is ever
 * printed.
 */
describe('MENSAGENS_POR_TIPO.amazonPedidoPrecisaAtencao', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.amazonPedidoPrecisaAtencao];
  const ORDER = '171-9876543-2109876';
  const FALLBACK = `O pedido ${ORDER} da Amazon precisa de atenção: confira o pedido no Seller Central.`;

  it('renders the order id and the motivo phrase in their slots', () => {
    expect(mensagem.corpo({ pedido: ORDER, motivo: MOTIVO_PEDIDO_AMAZON.coletaCancelada })).toBe(
      `O pedido ${ORDER} da Amazon precisa de atenção: a coleta de um pacote foi cancelada — a ` +
        'coleta, não o pedido. Reagende a coleta no Seller Central; o aviso se encerra quando ' +
        'nenhum pacote estiver com a coleta cancelada, ou se o pedido for cancelado.',
    );
  });

  it('★ is TOTAL over the ten motivo codes: every one has its own phrase, never the fallback', () => {
    expect(motivoPedidoAmazonSchema.options).toHaveLength(10);
    const frases = new Set<string>();
    for (const motivo of motivoPedidoAmazonSchema.options) {
      const corpo = mensagem.corpo({ pedido: ORDER, motivo });
      expect(corpo, motivo).not.toBe(FALLBACK);
      expect(corpo, motivo).not.toContain('undefined');
      expect(corpo, motivo).not.toContain(motivo);
      expect(corpo, motivo).toContain(ORDER);
      frases.add(corpo);
    }
    expect(frases.size).toBe(motivoPedidoAmazonSchema.options.length);
  });

  it('★ `aceitar-cancelamento` tells the operator to ACCEPT the cancellation in Seller Central, true for both of its producers', () => {
    const corpo = mensagem.corpo({
      pedido: ORDER,
      motivo: MOTIVO_PEDIDO_AMAZON.aceitarCancelamento,
    });
    expect(corpo).toContain('de um pedido que já foi impresso');
    expect(corpo).toContain('Aceite o cancelamento no Seller Central');
    // The three resolvers of the tipo's docblock: the cancellation executed, the
    // order shipped, or no request left (the seller declined it).
    expect(corpo).toContain(
      'quando a Amazon registrar o cancelamento ou o envio, ou quando não houver mais pedido de cancelamento aberto',
    );
    // The params carry only the CODE, and the NF-e and label steps raise it too
    // WITHOUT cancelling the pedido: the phrase must not claim the ERP cancelled
    // it, nor that the request came after the print.
    expect(corpo).not.toContain('marcou');
    expect(corpo).not.toContain('depois que');
  });

  it('★ `cancelado-so-no-erp` tells the operator to REOPEN the pedido or cancel it in Seller Central', () => {
    const corpo = mensagem.corpo({ pedido: ORDER, motivo: MOTIVO_PEDIDO_AMAZON.canceladoSoNoErp });
    expect(corpo).toContain('está cancelado no ERP, mas a Amazon ainda espera o envio');
    expect(corpo).toContain('Reabra o pedido no ERP para enviá-lo, ou cancele-o no Seller Central');
  });

  it('★ step 15: both Easy Ship scheduling refusals render their phrase, and each says when the aviso closes', () => {
    const dimensoes = mensagem.corpo({
      pedido: ORDER,
      motivo: MOTIVO_PEDIDO_AMAZON.dimensoesAusentes,
    });
    expect(dimensoes).toBe(
      `O pedido ${ORDER} da Amazon precisa de atenção: a Amazon recusou o agendamento da coleta ` +
        'porque o anúncio está sem dimensões ou peso — corrija no Seller Central e reimprima a ' +
        'etiqueta; o aviso se encerra quando a Amazon registrar o agendamento ou a coleta (na ' +
        'próxima atualização do pedido), ou se o pedido for cancelado.',
    );
    const recusado = mensagem.corpo({
      pedido: ORDER,
      motivo: MOTIVO_PEDIDO_AMAZON.agendamentoRecusado,
    });
    expect(recusado).toBe(
      `O pedido ${ORDER} da Amazon precisa de atenção: a Amazon recusou o agendamento da coleta — ` +
        'confira no Seller Central o peso e as dimensões do anúncio e o prazo do pedido, e agende ' +
        'a coleta por lá; o aviso se encerra quando a Amazon registrar o agendamento ou a coleta ' +
        '(na próxima atualização do pedido), ou se o pedido for cancelado.',
    );
    for (const corpo of [dimensoes, recusado]) {
      expect(corpo).toContain('o aviso se encerra');
      expect(corpo).toContain('na próxima atualização do pedido');
    }
    // `agendamento-recusado` names NO single remedy: never "corrija as dimensões".
    expect(recusado).not.toContain('corrija');
  });

  it('a request on an UNPRINTED pedido asks for a decision, never says it was cancelled', () => {
    const corpo = mensagem.corpo({
      pedido: ORDER,
      motivo: MOTIVO_PEDIDO_AMAZON.cancelamentoSolicitado,
    });
    expect(corpo).toContain('ainda não foi impresso');
    expect(corpo).toContain('Decida no Seller Central');
    expect(corpo).not.toContain('marcou o pedido como cancelado');
  });

  it('★ a code newer than this build, a per-conta code, an inherited key or a missing motivo falls back', () => {
    for (const motivo of [
      'motivo-do-futuro',
      MOTIVO_CONTA_AMAZON.contaSemOperacao,
      MOTIVO_IMPORTACAO_PARADA_AMAZON.semPermissao,
      'toString',
      '',
      7,
    ]) {
      expect(mensagem.corpo({ pedido: ORDER, motivo }), String(motivo)).toBe(FALLBACK);
    }
    expect(mensagem.corpo({})).toBe(
      'O pedido — da Amazon precisa de atenção: confira o pedido no Seller Central.',
    );
  });

  it('prints no value but the order id: an extra param never reaches the sentence', () => {
    const corpo = mensagem.corpo({
      pedido: ORDER,
      motivo: MOTIVO_PEDIDO_AMAZON.divergenciaItens,
      loja: 'Conta A',
      valor: 123.45,
    });
    expect(corpo).not.toContain('Conta A');
    expect(corpo).not.toContain('123');
  });

  it('renders the producer plano as stored, titled like its label, with no runbook', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.amazonPedidoPrecisaAtencao,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.amazon,
      params: { pedido: ORDER, motivo: MOTIVO_PEDIDO_AMAZON.canceladoSoNoErp },
      motivo: MOTIVO_PEDIDO_AMAZON.canceladoSoNoErp,
      urlInterna: { rota: ROTAS_AVISO.pedido.build(PEDIDO_ID), campo: null },
      relogioEvento: 1_800_000_000_654_321,
    });
    expect(aviso.urlInterna?.rota).toBe(`/pedidos/${PEDIDO_ID}/editar`);
    expect(mensagem.corpo(aviso.params)).toContain(`O pedido ${ORDER} da Amazon`);
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.amazonPedidoPrecisaAtencao);
    expect(mensagem.runbook).toBeUndefined();
  });
});

describe('MENSAGENS_POR_TIPO.amazonContaPrecisaAtencao', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.amazonContaPrecisaAtencao];
  const FALLBACK = 'A conta da Amazon precisa de atenção: confira o cadastro da conta.';

  it('renders the motivo phrase, and says what to do in the conta', () => {
    expect(mensagem.corpo({ motivo: MOTIVO_CONTA_AMAZON.contaSemOperacao })).toBe(
      'A conta da Amazon precisa de atenção: ela não tem operação definida, então os pedidos ' +
        'dela entram no ERP sem operação. Defina a operação no cadastro da conta: os pedidos já ' +
        'importados a recebem na próxima atualização de cada um pela Amazon, e o aviso se ' +
        'encerra na próxima importação de pedido da conta.',
    );
    expect(mensagem.corpo({ motivo: MOTIVO_CONTA_AMAZON.intermediadorDivergente })).toContain(
      'Corrija o CNPJ do intermediador no cadastro da conta',
    );
  });

  it('★ is TOTAL over the eleven motivo codes: every one has its own phrase, never the fallback', () => {
    expect(motivoContaAmazonSchema.options).toHaveLength(11);
    const frases = new Set<string>();
    for (const motivo of motivoContaAmazonSchema.options) {
      const corpo = mensagem.corpo({ motivo });
      expect(corpo, motivo).not.toBe(FALLBACK);
      expect(corpo, motivo).not.toContain('undefined');
      expect(corpo, motivo).not.toContain(motivo);
      frases.add(corpo);
    }
    expect(frases.size).toBe(motivoContaAmazonSchema.options.length);
  });

  describe('★ step 12: the five stock motivos', () => {
    const ESTOQUE = [
      MOTIVO_CONTA_AMAZON.estoqueSemDeposito,
      MOTIVO_CONTA_AMAZON.estoqueDepositoSemLinhas,
      MOTIVO_CONTA_AMAZON.estoqueVinculosRecusados,
      MOTIVO_CONTA_AMAZON.estoqueRecusadoPelaAmazon,
      MOTIVO_CONTA_AMAZON.feedEstoqueFalhou,
    ];

    it.each(ESTOQUE)('`%s` says when the aviso closes, and prints no digit', (motivo) => {
      const corpo = mensagem.corpo({ motivo });
      expect(corpo).toMatch(/^A conta da Amazon precisa de atenção: /);
      expect(corpo).toContain('o aviso se encerra');
      // One row stands for any number of SKUs: no count, no SKU, no quantity.
      expect(corpo).not.toMatch(/[0-9]/);
    });

    it.each(ESTOQUE)('`%s` names where to look: the ERP or the Seller Central', (motivo) => {
      const corpo = mensagem.corpo({ motivo });
      expect(
        ['no cadastro da conta', 'nos produtos do ERP', 'na Seller Central'].some((onde) =>
          corpo.includes(onde),
        ),
        corpo,
      ).toBe(true);
    });

    it('the two that point at Amazon say "na Seller Central" (feminine), never "no Seller Central"', () => {
      for (const motivo of [
        MOTIVO_CONTA_AMAZON.estoqueRecusadoPelaAmazon,
        MOTIVO_CONTA_AMAZON.feedEstoqueFalhou,
      ]) {
        expect(mensagem.corpo({ motivo }), motivo).toContain('na Seller Central');
      }
      for (const motivo of ESTOQUE) {
        expect(mensagem.corpo({ motivo }), motivo).not.toContain('no Seller Central');
      }
    });

    it('`estoque-sem-deposito` sends the operator to the conta, and closes on the next sync', () => {
      expect(mensagem.corpo({ motivo: MOTIVO_CONTA_AMAZON.estoqueSemDeposito })).toBe(
        'A conta da Amazon precisa de atenção: ela não tem depósito definido, então o ERP não ' +
          'calcula nem envia o estoque dos anúncios dela para a Amazon. Defina o depósito no ' +
          'cadastro da conta; o aviso se encerra na próxima sincronização de estoque, poucos ' +
          'minutos depois.',
      );
    });

    it('the reconcile-closed motivos close on a daily stock check, never "na próxima importação"', () => {
      for (const motivo of [
        MOTIVO_CONTA_AMAZON.estoqueDepositoSemLinhas,
        MOTIVO_CONTA_AMAZON.estoqueVinculosRecusados,
        MOTIVO_CONTA_AMAZON.estoqueRecusadoPelaAmazon,
      ]) {
        const corpo = mensagem.corpo({ motivo });
        expect(corpo, motivo).toContain('conferência diária');
        expect(corpo, motivo).not.toContain('importação');
      }
      // NEAR-MISS: the import motivo closes on the next import.
      expect(mensagem.corpo({ motivo: MOTIVO_CONTA_AMAZON.contaSemOperacao })).toContain(
        'na próxima importação',
      );
    });

    it('`estoque-vinculos-recusados` names its four causes, and a produto with variações is not one', () => {
      const corpo = mensagem.corpo({ motivo: MOTIVO_CONTA_AMAZON.estoqueVinculosRecusados });
      expect(corpo).toContain(
        '(o mesmo SKU em mais de um produto, um SKU sem produto, um anúncio filho com o SKU ou o ' +
          'ASIN do anúncio pai, ou um vínculo com o anúncio pai que não dá para conferir); esses ' +
          'anúncios continuam vendendo com a última quantidade enviada.',
      );
      expect(corpo).not.toContain('variações');
    });

    it('`feed-estoque-falhou` closes on a finished batch send, or on a clean daily check', () => {
      const corpo = mensagem.corpo({ motivo: MOTIVO_CONTA_AMAZON.feedEstoqueFalhou });
      expect(corpo).toContain('quando a Amazon concluir um envio de estoque em lote');
      expect(corpo).toContain('não estiverem falhando seguidamente');
    });
  });

  it('★ a code newer than this build, a per-pedido code, an inherited key or a missing motivo falls back', () => {
    for (const motivo of [
      'motivo-do-futuro',
      MOTIVO_PEDIDO_AMAZON.divergenciaItens,
      'constructor',
      '',
      3,
    ]) {
      expect(mensagem.corpo({ motivo }), String(motivo)).toBe(FALLBACK);
    }
    expect(mensagem.corpo({})).toBe(FALLBACK);
  });

  it('prints no value at all: the route already names the conta', () => {
    expect(
      mensagem.corpo({ motivo: MOTIVO_CONTA_AMAZON.contaSemOperacao, loja: 'Conta A' }),
    ).not.toContain('Conta A');
  });

  it('renders the producer plano as stored, titled like its label, with no runbook', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.amazonContaPrecisaAtencao,
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.amazon,
      params: { motivo: MOTIVO_CONTA_AMAZON.intermediadorDivergente },
      motivo: MOTIVO_CONTA_AMAZON.intermediadorDivergente,
      urlInterna: { rota: ROTAS_AVISO.canalAmazon.build('int-1'), campo: null },
      relogioEvento: 1_800_000_000_654_321,
    });
    expect(aviso.urlInterna?.rota).toBe('/canais/amazon/int-1');
    expect(mensagem.corpo(aviso.params)).toContain('CNPJ do intermediador');
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.amazonContaPrecisaAtencao);
    expect(mensagem.runbook).toBeUndefined();
  });
});

/**
 * The status write-back tipo (Loja Integrada step 7, PR 7-d), rendered with the
 * params its producer (`apps/loja-integrada/lib/lojaIntegrada/rastreio/avisosRastreio.ts`)
 * writes: `{ loja, pedido, motivo }`, plus `situacao` (a situação CODIGO) for the
 * situação motivos, `estado` (the ERP freight estado) for `transicao-lateral` and
 * `situacao-nao-paga`, and `status` (a number) for `escrita-recusada`.
 */
describe('MENSAGENS_POR_TIPO.lojaIntegradaRastreioDivergente', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.lojaIntegradaRastreioDivergente];
  const M = MOTIVO_RASTREIO_DIVERGENTE_LI;
  const base = { loja: 'Conta A', pedido: '165' };

  it('is TOTAL over the motivo codes: each its own sentence, never the fallback', () => {
    const frases = new Set<string>();
    for (const motivo of motivoRastreioDivergenteLiSchema.options) {
      const corpo = mensagem.corpo({
        ...base,
        motivo,
        situacao: CODIGO_SITUACAO_LI.pedidoCancelado,
        estado: 'postado',
        status: 400,
      });
      expect(corpo, motivo).not.toContain('não conseguiu refletir');
      expect(corpo, motivo).not.toContain('undefined');
      expect(corpo, motivo).toContain('165 da loja Conta A');
      frases.add(corpo);
    }
    expect(frases.size).toBe(motivoRastreioDivergenteLiSchema.options.length);
  });

  it('situacao-bloqueada: names the situação by its LABEL, and says nothing was sent', () => {
    expect(
      mensagem.corpo({
        ...base,
        motivo: M.situacaoBloqueada,
        situacao: CODIGO_SITUACAO_LI.cancelamentoSolicitado,
      }),
    ).toBe(
      'A Loja Integrada mostra o pedido 165 da loja Conta A como Cancelamento solicitado. O ERP ' +
        'não enviou o rastreio nem alterou a situação. Confira o pedido no painel da Loja Integrada.',
    );
  });

  it('situacao-nao-paga NAMES the ERP estado (the ERP already shipped it)', () => {
    expect(
      mensagem.corpo({
        ...base,
        motivo: M.situacaoNaoPaga,
        situacao: CODIGO_SITUACAO_LI.pagamentoEmAnalise,
        estado: 'postado',
      }),
    ).toBe(
      'A Loja Integrada mostra o pedido 165 da loja Conta A como não pago (Pagamento em análise), ' +
        'mas no ERP ele já está postado. O ERP não enviou o rastreio nem alterou a situação. ' +
        'Confira o pagamento antes de atualizar o pedido no painel.',
    );
  });

  it('transicao-lateral: the ERP estado and the LI situação, "Nada foi alterado"', () => {
    expect(
      mensagem.corpo({
        ...base,
        motivo: M.transicaoLateral,
        situacao: CODIGO_SITUACAO_LI.pedidoEntregue,
        estado: 'aguardandoRetirada',
      }),
    ).toBe(
      'O ERP marcou o pedido 165 da loja Conta A como aguardando retirada, mas a Loja Integrada ' +
        'mostra Pedido entregue. Nada foi alterado.',
    );
  });

  it('escrita-recusada at 401/403 names the token’s WRITE permission; any other status does not', () => {
    for (const status of [401, 403]) {
      expect(mensagem.corpo({ ...base, motivo: M.escritaRecusada, status })).toBe(
        `A Loja Integrada recusou a atualização do pedido 165 da loja Conta A (HTTP ${String(status)}) ` +
          'depois de várias tentativas. O token continua lendo pedidos; confira no painel da ' +
          'Loja Integrada se ele tem permissão para alterar pedidos.',
      );
    }
    expect(mensagem.corpo({ ...base, motivo: M.escritaRecusada, status: 400 })).toBe(
      'A Loja Integrada recusou a atualização do pedido 165 da loja Conta A (HTTP 400).',
    );
  });

  it('situacao-sobrescrita warns the buyer may have been e-mailed', () => {
    expect(
      mensagem.corpo({
        ...base,
        motivo: M.situacaoSobrescrita,
        situacao: CODIGO_SITUACAO_LI.cancelamentoSolicitado,
      }),
    ).toContain('o comprador pode já ter recebido o e-mail da nova situação');
  });

  it('an unknown situação is shown as received, never as "undefined"', () => {
    expect(
      mensagem.corpo({ ...base, motivo: M.situacaoDesconhecida, situacao: 'pedido_em_transporte' }),
    ).toContain('"pedido_em_transporte"');
  });

  it('a code newer than this build, an inherited key or a missing motivo falls back to the neutral sentence', () => {
    for (const motivo of ['motivo-do-futuro', 'toString', '', 7]) {
      expect(mensagem.corpo({ ...base, motivo }), String(motivo)).toBe(
        'O ERP não conseguiu refletir o envio do pedido 165 da loja Conta A na Loja Integrada. ' +
          'Confira o pedido no painel da Loja Integrada.',
      );
    }
    expect(mensagem.corpo({})).not.toContain('undefined');
  });

  it('renders the producer plano as stored, titled like its label, opening on the pedido', () => {
    const aviso = comoArmazenado({
      tipo: TIPO_AVISO.lojaIntegradaRastreioDivergente,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.lojaIntegrada,
      params: {
        ...base,
        motivo: M.situacaoSobrescrita,
        situacao: CODIGO_SITUACAO_LI.cancelamentoSolicitado,
      },
      motivo: M.situacaoSobrescrita,
      urlInterna: { rota: ROTAS_AVISO.pedido.build(PEDIDO_ID), campo: null },
      relogioEvento: 1_789_000_000_123_000,
    });
    expect(aviso.urlInterna?.rota).toBe(`/pedidos/${PEDIDO_ID}/editar`);
    expect(mensagem.corpo(aviso.params)).toContain('Cancelamento solicitado');
    expect(mensagem.titulo).toBe(TIPO_AVISO_LABELS.lojaIntegradaRastreioDivergente);
  });
});

describe('MENSAGENS_POR_TIPO.devolucaoComImpacto', () => {
  const mensagem = MENSAGENS_POR_TIPO[TIPO_AVISO.devolucaoComImpacto];

  it('names the charge with its amount and the reputation hit', () => {
    const corpo = mensagem.corpo({
      pedido: '2000012345678',
      tarifas: 'cobradas',
      reputacao: 'afetada',
      totalCentavos: 2390,
    });
    expect(corpo).toContain('2000012345678');
    expect(corpo).toMatch(/gerou tarifas de R\$\s23,90/);
    expect(corpo).toContain('afetou a reputação');
    expect(corpo).toContain('"Ciente"');
  });

  it('says a risk is a risk, not a hit', () => {
    const corpo = mensagem.corpo({ pedido: 'X', tarifas: 'nenhuma', reputacao: 'emRisco' });
    expect(corpo).toContain('pode afetar a reputação');
    expect(corpo).not.toContain('afetou');
    expect(corpo).not.toContain('tarifas');
  });

  it('falls back to neutral wording for codes this build does not know', () => {
    const corpo = mensagem.corpo({ pedido: 'X', tarifas: 'parcial', reputacao: 'excluida' });
    expect(corpo).toContain('teve impacto no canal');
    expect(corpo).not.toContain('undefined');
  });

  it('omits an amount that is not a positive integer of centavos', () => {
    const corpo = mensagem.corpo({ pedido: 'X', tarifas: 'cobradas', totalCentavos: 12.5 });
    expect(corpo).toContain('gerou tarifas.');
  });
});
