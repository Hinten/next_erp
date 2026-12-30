import { describe, expect, it } from 'vitest';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_ILEGIVEL_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  ESTADO_ANUNCIO_LI,
  MENSAGEM_INICIO_ANUNCIO_LI,
  MODO_LI,
  type RespostaAnuncioLi,
} from '@delfrance/schemas';

import {
  FILHO_LI as FILHO,
  PAI_LI as PAI,
  respostaAnuncioLiFalsa as cartao,
  semVinculoLi as semLink,
  vinculadoLi as ligado,
  vinculoComProblemaLi as quebrado,
} from '@/lib/testing/respostaAnuncioLiFalsa';

import {
  acaoVisivelLi,
  aposAcaoIncertaLi,
  cartaoComEnvioIniciadoLi,
  cartaoComStatusIniciadoLi,
  CODIGOS_CERTOS_ANUNCIO_LI,
  ehNovoLi,
  ehVinculadoLi,
  envioBloqueadoLi,
  intervaloDoCartaoLi,
  MENSAGEM_ANUNCIOS_DESLIGADOS_LI,
  MENSAGEM_BACKEND_SEM_ANUNCIOS_LI,
  modoAbertoLi,
  motivoDesligadoLi,
  motivoDoEnviarDesligadoLi,
  semVinculoNoAlvoLi,
  situacaoDoCartaoLi,
  temProblemaLi,
  urlDaLojaLi,
  urlDoPainelLi,
  type AcaoDoCartaoLi,
} from './anuncio';
import {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
} from './client';
import { classificarFalhaLi } from './erros';

/**
 * What the listing card says and allows (master plan step 11). Every value is invented; no request
 * leaves this file, for nothing here makes one.
 */

const NENHUM = [semLink(PAI), semLink(FILHO)];

const { enviar, pausar, reativar } = ACAO_ANUNCIO_LI;
const { executando, erro, simulado, concluido, rascunho } = ESTADO_ANUNCIO_LI;
const COM_PROBLEMAS = CODIGO_ANUNCIO_LI.comProblemas;

/** A job that runs, and one that is stored as running but stopped. */
const rodando = (acao: string | null) => ({ emAndamento: true, estado: executando, acao });
const parou = (acao: string | null) => ({ emAndamento: false, estado: executando, acao });
/** A failure that wrote the card's own sentence. */
const falhou = (acao: string | null, codigo: string = CODIGO_ANUNCIO_LI.falhaInterna) => ({
  estado: erro,
  acao,
  codigo,
  codigoDe: acao,
  mensagem: 'Frase do backend.',
});

describe('modoAbertoLi', () => {
  it.each([
    [MODO_LI.on, true],
    [MODO_LI.dryRun, true],
    [MODO_LI.off, false],
    ['ON', false],
    ['pausado', false],
    ['', false],
  ])('%s ⇒ open: %s', (modo, aberto) => {
    expect(modoAbertoLi(modo)).toBe(aberto);
  });
});

describe('a link’s word', () => {
  it.each([
    ['novo', 'novo'],
    ['vinculado', 'vinculado'],
    ['dois-ids', 'problema'],
    ['id-ilegivel', 'problema'],
    ['palavra-nova', 'problema'],
  ])('%s ⇒ %s, and nothing else', (tipo, esperado) => {
    const lido = {
      novo: ehNovoLi(tipo),
      vinculado: ehVinculadoLi(tipo),
      problema: temProblemaLi(tipo),
    };
    expect(lido).toEqual({ novo: false, vinculado: false, problema: false, [esperado]: true });
  });
});

describe('situacaoDoCartaoLi', () => {
  const rotulo = (id: string) => `SKU de ${id}`;
  const SEM_LINK =
    'O ERP não está ligado a nenhum produto desta loja. Se ele já está na loja, importe com «Só ' +
    'vincular» antes de enviar. Se não está, o Enviar cria o produto.';
  const SOBROU_VARIACAO =
    'O produto principal está sem vínculo, mas ainda há variação vinculada. Clique em «Desvincular ' +
    'produto» para terminar e depois importe com «Só vincular».';
  const PAUSADO = 'O ERP pausou este produto nesta loja.';
  const TESTE =
    'Terminou em modo de teste: há mudanças que não foram gravadas na loja. Veja os avisos.';
  const MINUTOS = 'Leva alguns minutos.';
  const PAUSA_PAROU =
    'A pausa parou antes do fim: o produto ainda pode estar à venda. Clique em Pausar de novo.';
  const ENVIO_PAROU = 'O envio parou antes do fim. Clique em Enviar para continuar.';
  const PAI_QUEBRADO =
    'O vínculo do produto principal tem um problema. Clique em «Desvincular produto» e importe de ' +
    'novo com «Só vincular».';
  const FILHO_QUEBRADO =
    `O vínculo de SKU de ${FILHO} tem um problema. Desvincule essa variação na lista de itens e ` +
    'importe de novo com «Só vincular».';
  const NA_LIXEIRA =
    'Na última leitura, o produto estava na lixeira da loja. Restaure no painel da loja e depois ' +
    'clique em Enviar.';
  const OCULTO =
    'O primeiro envio não terminou de mostrar o produto. Clique em Enviar com «Mostrar na loja ' +
    'quando terminar» marcado.';
  const TIRADO =
    'O ERP tirou o produto da loja. Para voltar, clique em Reativar. Se alguém o mostrou pelo ' +
    'painel, ele pode estar à venda.';
  const EXISTE = 'Este produto já existe na loja. Confira a ficha antes do primeiro envio.';

  it.each<[string, Partial<RespostaAnuncioLi>, string, string, string | null, boolean?]>([
    // [case, the card, badge, colour, text, opens the list]
    [
      'a document no click can decide on: the backend’s own sentence',
      { codigo: CODIGO_ANUNCIO_ILEGIVEL_LI, mensagem: 'Frase do backend.' },
      'Registro ilegível',
      'red',
      'Frase do backend.',
    ],
    [
      'that document with no link: the send that would create it is refused too',
      { codigo: CODIGO_ANUNCIO_ILEGIVEL_LI, mensagem: 'Frase do backend.', vinculos: NENHUM },
      'Registro ilegível',
      'red',
      'Frase do backend.',
    ],
    [
      'that document, though it says a job runs',
      { ...rodando(enviar), codigo: CODIGO_ANUNCIO_ILEGIVEL_LI, mensagem: 'Frase do backend.' },
      'Registro ilegível',
      'red',
      'Frase do backend.',
    ],
    [
      'an Enviar runs',
      rodando(enviar),
      'Enviando',
      'blue',
      'Pode sair desta página: o envio continua.',
    ],
    ['a Pausar runs', rodando(pausar), 'Pausando', 'blue', MINUTOS],
    ['a Reativar runs', rodando(reativar), 'Voltando à loja', 'blue', MINUTOS],
    ['a job of another action runs', rodando('trocar'), 'Em andamento', 'blue', MINUTOS],
    ['a job of no known action runs', rodando(null), 'Em andamento', 'blue', MINUTOS],
    [
      'a create runs: no word of a missing link while it does',
      { ...rodando(enviar), vinculos: NENHUM },
      'Enviando',
      'blue',
      'Pode sair desta página: o envio continua.',
    ],
    [
      'a running job over a link problem',
      { ...rodando(pausar), vinculos: [quebrado(PAI)] },
      'Pausando',
      'blue',
      MINUTOS,
    ],

    ['an Enviar stopped', parou(enviar), 'Parou sem terminar', 'orange', ENVIO_PAROU],
    ['a Pausar stopped', parou(pausar), 'Parou sem terminar', 'orange', PAUSA_PAROU],
    [
      'a Reativar stopped',
      parou(reativar),
      'Parou sem terminar',
      'orange',
      'O produto pode não ter voltado à loja. Clique em Reativar de novo.',
    ],
    [
      'another action stopped',
      parou('trocar'),
      'Parou sem terminar',
      'orange',
      'A última ação parou antes do fim.',
    ],
    [
      'a create stopped: its own sentence, then the missing link',
      { ...parou(enviar), vinculos: NENHUM },
      'Parou sem terminar',
      'orange',
      `${ENVIO_PAROU} ${SEM_LINK}`,
    ],
    [
      'a Pausar stopped over a link problem: the product may still be on sale',
      { ...parou(pausar), vinculos: [quebrado(PAI)] },
      'Parou sem terminar',
      'orange',
      PAUSA_PAROU,
    ],
    [
      'a Pausar stopped and the product was unlinked',
      { ...parou(pausar), vinculos: NENHUM },
      'Sem vínculo',
      'gray',
      SEM_LINK,
    ],

    [
      'the main product’s link has a problem',
      { vinculos: [quebrado(PAI), ligado(FILHO, 501)] },
      'Vínculo com problema',
      'orange',
      PAI_QUEBRADO,
      true,
    ],
    [
      'the main product’s link has a problem, so nobody knows whether its first send ended',
      { primeiraTerminada: false, vinculos: [quebrado(PAI), ligado(FILHO, 501)] },
      'Vínculo com problema',
      'orange',
      PAI_QUEBRADO,
      true,
    ],
    [
      'a variation’s link has one and the main product is in the trash',
      { vinculos: [ligado(PAI, 500, true), quebrado(FILHO)] },
      'Vínculo com problema',
      'orange',
      FILHO_QUEBRADO,
      true,
    ],
    [
      'both links have one: the main product’s first',
      { vinculos: [quebrado(PAI, 'id-ilegivel'), quebrado(FILHO)] },
      'Vínculo com problema',
      'orange',
      PAI_QUEBRADO,
      true,
    ],
    [
      'a variation’s link has one, over an old error and a pause',
      { ...falhou(enviar), pausado: true, vinculos: [ligado(PAI, 500), quebrado(FILHO)] },
      'Vínculo com problema',
      'orange',
      `${FILHO_QUEBRADO} ${PAUSADO}`,
      true,
    ],
    [
      'a variation’s link has one on a product nobody paused',
      { vinculos: [ligado(PAI, 500), quebrado(FILHO)] },
      'Vínculo com problema',
      'orange',
      FILHO_QUEBRADO,
      true,
    ],
    [
      'the main product’s link has one over a pause: nobody knows which product was paused',
      { pausado: true, vinculos: [quebrado(PAI), ligado(FILHO, 501)] },
      'Vínculo com problema',
      'orange',
      PAI_QUEBRADO,
      true,
    ],
    [
      'a variation’s link has one and the main product has none: one way out, not two',
      { pausado: true, vinculos: [semLink(PAI), quebrado(FILHO)] },
      'Vínculo com problema',
      'orange',
      SOBROU_VARIACAO,
      true,
    ],

    ['an Enviar failed', falhou(enviar), 'O envio não terminou', 'red', null],
    [
      'an Enviar failed on a product in the trash: its own reason first',
      { ...falhou(enviar), vinculos: [ligado(PAI, 500, true)] },
      'O envio não terminou',
      'red',
      null,
    ],
    [
      'the first Enviar failed before it showed the product',
      { ...falhou(enviar), primeiraTerminada: false },
      'O envio não terminou',
      'red',
      null,
    ],
    [
      'an Enviar left items behind',
      falhou(enviar, COM_PROBLEMAS),
      'Enviado com problemas',
      'orange',
      null,
    ],
    ['a Pausar failed', falhou(pausar), 'A pausa não terminou', 'red', null],
    ['a Reativar failed', falhou(reativar), 'Não voltou à loja', 'red', null],
    ['another action failed', falhou('trocar'), 'Terminou com erro', 'red', null],
    [
      'a Pausar failed over an open Enviar error, whose sentence keeps its place',
      { ...falhou(pausar, COM_PROBLEMAS), codigoDe: enviar },
      'A pausa não terminou',
      'red',
      'O produto ainda pode estar à venda. Clique em Pausar de novo. O motivo está em Avisos.',
    ],
    [
      'a Reativar failed over an open Enviar error, on a product the ERP paused',
      { ...falhou(reativar), codigoDe: enviar, pausado: true },
      'Não voltou à loja',
      'red',
      `O produto não voltou à loja. O motivo está em Avisos. ${PAUSADO}`,
    ],
    [
      'an Enviar left items behind on a product the ERP paused',
      { ...falhou(enviar, COM_PROBLEMAS), pausado: true },
      'Enviado com problemas',
      'orange',
      PAUSADO,
    ],
    [
      'a create failed: the pause of the product unlinked before says nothing',
      { ...falhou(enviar), vinculos: NENHUM, pausado: true },
      'O envio não terminou',
      'red',
      SEM_LINK,
    ],
    [
      'an Enviar left items behind and the product was unlinked',
      { ...falhou(enviar, COM_PROBLEMAS), vinculos: NENHUM },
      'Sem vínculo',
      'gray',
      SEM_LINK,
    ],
    [
      'a Pausar failed and the product was unlinked',
      { ...falhou(pausar), vinculos: NENHUM },
      'Sem vínculo',
      'gray',
      SEM_LINK,
    ],

    ['a test ended', { estado: simulado, acao: enviar }, 'Teste terminado', 'gray', TESTE],
    [
      'a test ended on a product in the trash',
      { estado: simulado, acao: enviar, vinculos: [ligado(PAI, 500, true)] },
      'Teste terminado',
      'gray',
      TESTE,
    ],
    [
      'a test ended on a product its first send did not show',
      { estado: simulado, acao: enviar, primeiraTerminada: false },
      'Teste terminado',
      'gray',
      TESTE,
    ],
    [
      'a test of a pause ended on a product the ERP paused before',
      { estado: simulado, acao: pausar, pausado: true },
      'Teste terminado',
      'gray',
      `${TESTE} ${PAUSADO}`,
    ],
    [
      'a test of a create ended',
      { estado: simulado, acao: enviar, vinculos: NENHUM },
      'Teste terminado',
      'gray',
      `${TESTE} ${SEM_LINK}`,
    ],
    [
      'a test of a pause ended and the product was unlinked',
      { estado: simulado, acao: pausar, vinculos: NENHUM },
      'Sem vínculo',
      'gray',
      SEM_LINK,
    ],

    ['nothing linked and nothing run', { vinculos: NENHUM }, 'Sem vínculo', 'gray', SEM_LINK],
    [
      'only a variation is linked: an Enviar would not create the product',
      { vinculos: [semLink(PAI), ligado(FILHO, 501)] },
      'Sem vínculo',
      'gray',
      SOBROU_VARIACAO,
    ],
    [
      'an Enviar ended well and the product was unlinked: never "Enviado"',
      { estado: concluido, acao: enviar, vinculos: NENHUM, primeiraTerminada: false },
      'Sem vínculo',
      'gray',
      SEM_LINK,
    ],
    ['a card with no item at all', { vinculos: [] }, 'Sem vínculo', 'gray', SEM_LINK],
    [
      'the store’s product in the trash, over an Enviar that ended well',
      { estado: concluido, acao: enviar, vinculos: [ligado(PAI, 500, true)] },
      'Na lixeira da loja',
      'orange',
      NA_LIXEIRA,
    ],
    [
      'in the trash and paused: a Reativar would not bring it back',
      { pausado: true, vinculos: [ligado(PAI, 500, true)] },
      'Na lixeira da loja',
      'orange',
      NA_LIXEIRA,
    ],
    [
      'in the trash before its first send showed it',
      { primeiraTerminada: false, vinculos: [ligado(PAI, 500, true)] },
      'Na lixeira da loja',
      'orange',
      NA_LIXEIRA,
    ],
    [
      'only a variation in the trash: the list says it',
      { estado: concluido, acao: enviar, vinculos: [ligado(PAI, 500), ligado(FILHO, 501, true)] },
      'Enviado',
      'green',
      null,
    ],
    [
      'the first send did not show the product',
      { primeiraTerminada: false },
      'Oculto na loja',
      'yellow',
      OCULTO,
    ],
    [
      'paused during the first send: a Reativar would be refused, so nobody is sent to it',
      { estado: concluido, acao: pausar, pausado: true, primeiraTerminada: false },
      'Oculto na loja',
      'yellow',
      OCULTO,
    ],
    [
      'paused, whatever ended last',
      { estado: concluido, acao: enviar, pausado: true },
      'Pausado',
      'gray',
      TIRADO,
    ],
    ['an Enviar ended', { estado: concluido, acao: enviar }, 'Enviado', 'green', null],
    [
      'a real Enviar ended and the valve was closed later',
      { estado: concluido, acao: enviar, modo: MODO_LI.off },
      'Enviado',
      'green',
      null,
    ],
    [
      'an Enviar ended in test',
      { estado: concluido, acao: enviar, modo: MODO_LI.dryRun },
      'Concluído',
      'gray',
      'Em modo de teste, preço e estoque não são enviados.',
    ],
    ['a Reativar ended', { estado: concluido, acao: reativar }, 'De volta à loja', 'green', null],
    [
      'a Reativar that had nothing to change ended in test',
      { estado: concluido, acao: reativar, modo: MODO_LI.dryRun },
      'De volta à loja',
      'green',
      null,
    ],
    ['a Pausar ended', { estado: concluido, acao: pausar }, 'Concluído', 'green', null],
    ['another action ended', { estado: concluido, acao: 'trocar' }, 'Concluído', 'green', null],
    ['linked by the import, never sent', {}, 'Vinculado', 'gray', EXISTE],
    ['only the card was saved', { estado: rascunho, acao: enviar }, 'Vinculado', 'gray', EXISTE],
    [
      'the same, with the stamp of that save: it was not sent either',
      { estado: rascunho, acao: enviar, fichaEm: 1_000 },
      'Vinculado',
      'gray',
      EXISTE,
    ],
    [
      'linked by the import, in test: a send can be prepared there too',
      { modo: MODO_LI.dryRun },
      'Vinculado',
      'gray',
      EXISTE,
    ],
    [
      'linked by the import with the valve closed: no send to prepare',
      { modo: MODO_LI.off },
      'Vinculado',
      'gray',
      'Este produto já existe na loja.',
    ],
  ])('%s', (_caso, over, selo, cor, texto, abreItens = false) => {
    // Two badges hide what is stored: one says it itself, the other's link is gone.
    const mostraProblemas = !['Registro ilegível', 'Sem vínculo'].includes(selo);
    const esperado = { selo, cor, texto, abreItens, mostraProblemas };
    expect(situacaoDoCartaoLi(cartao(over), rotulo)).toEqual(esperado);
  });
});

describe('the buttons', () => {
  const ACOES: readonly AcaoDoCartaoLi[] = [pausar, reativar, 'desvincular'];
  /** Which buttons the card has. */
  const visiveis = (over: Partial<RespostaAnuncioLi>) =>
    ACOES.filter((acao) => acaoVisivelLi(acao, cartao(over)));
  /** Why each one is off; `null`: on. */
  const motivos = (over: Partial<RespostaAnuncioLi>) =>
    Object.fromEntries(ACOES.map((acao) => [acao, motivoDesligadoLi(acao, cartao(over))]));

  const DESLIGADO = MENSAGEM_ANUNCIOS_DESLIGADOS_LI;
  const ILEGIVEL = 'O registro deste anúncio não pode ser lido.';
  const ESPERE = 'Espere a ação em andamento terminar.';
  const ANTES = 'Desvincule o produto inteiro antes.';
  const PRIMEIRO =
    'O primeiro envio não terminou. Clique em Enviar com «Mostrar na loja quando terminar» marcado.';

  it.each<[string, Partial<RespostaAnuncioLi>, readonly AcaoDoCartaoLi[]]>([
    ['linked', {}, [pausar, reativar, 'desvincular']],
    [
      'paused: the pause is what the ERP remembers, so both stay',
      { pausado: true },
      [pausar, reativar, 'desvincular'],
    ],
    ['no link at all', { vinculos: NENHUM }, []],
    [
      'no link while a create runs: it can be stopped',
      { ...rodando(enviar), vinculos: NENHUM },
      [pausar],
    ],
    [
      'no link while a Pausar stops that create: it stays, and says why it is off',
      { ...rodando(pausar), vinculos: NENHUM },
      [pausar],
    ],
    ['only a variation linked', { vinculos: [semLink(PAI), ligado(FILHO, 501)] }, ['desvincular']],
    [
      'only a variation’s link, with a problem',
      { vinculos: [semLink(PAI), quebrado(FILHO)] },
      ['desvincular'],
    ],
    [
      'the main product’s link has a problem',
      { vinculos: [quebrado(PAI)] },
      [pausar, reativar, 'desvincular'],
    ],
  ])('drawn, %s', (_caso, over, esperado) => {
    expect(visiveis(over)).toEqual(esperado);
  });

  it.each<[string, Partial<RespostaAnuncioLi>, Record<AcaoDoCartaoLi, string | null>]>([
    ['linked and idle', {}, { pausar: null, reativar: null, desvincular: null }],
    ['in test', { modo: MODO_LI.dryRun }, { pausar: null, reativar: null, desvincular: null }],
    [
      'the valve closed: an unlink writes nothing in the store',
      { modo: MODO_LI.off },
      { pausar: DESLIGADO, reativar: DESLIGADO, desvincular: null },
    ],
    [
      'a mode this build does not know',
      { modo: 'metade' },
      { pausar: DESLIGADO, reativar: DESLIGADO, desvincular: null },
    ],
    [
      'the valve closed over an unreadable document: the first reason',
      { modo: MODO_LI.off, codigo: CODIGO_ANUNCIO_ILEGIVEL_LI },
      { pausar: DESLIGADO, reativar: DESLIGADO, desvincular: ILEGIVEL },
    ],
    [
      'an unreadable document, though it says a job runs',
      { codigo: CODIGO_ANUNCIO_ILEGIVEL_LI, ...rodando(enviar) },
      { pausar: ILEGIVEL, reativar: ILEGIVEL, desvincular: ILEGIVEL },
    ],
    [
      'an Enviar runs: a pause takes it over',
      rodando(enviar),
      { pausar: null, reativar: ESPERE, desvincular: ESPERE },
    ],
    [
      'a create runs, with nothing linked yet',
      { ...rodando(enviar), vinculos: NENHUM, primeiraTerminada: false },
      { pausar: null, reativar: ESPERE, desvincular: ESPERE },
    ],
    ['a Reativar runs', rodando(reativar), { pausar: null, reativar: ESPERE, desvincular: ESPERE }],
    [
      'a Pausar runs',
      rodando(pausar),
      { pausar: 'A pausa já está em andamento.', reativar: ESPERE, desvincular: ESPERE },
    ],
    [
      'a Pausar stopped without an end: again',
      parou(pausar),
      { pausar: null, reativar: null, desvincular: null },
    ],
    [
      'the main product’s link has a problem',
      { vinculos: [quebrado(PAI), ligado(FILHO, 501)] },
      { pausar: ANTES, reativar: ANTES, desvincular: null },
    ],
    [
      'the main product’s link has one, so its first send is not known to have ended',
      { vinculos: [quebrado(PAI)], primeiraTerminada: false },
      { pausar: ANTES, reativar: ANTES, desvincular: null },
    ],
    [
      'the main product’s link has one while a Pausar runs: the pause is what to wait for',
      { ...rodando(pausar), vinculos: [quebrado(PAI)] },
      { pausar: 'A pausa já está em andamento.', reativar: ESPERE, desvincular: ESPERE },
    ],
    [
      'the main product’s link has one while an Enviar runs: the backend refuses the pause too',
      { ...rodando(enviar), vinculos: [quebrado(PAI)] },
      { pausar: ANTES, reativar: ESPERE, desvincular: ESPERE },
    ],
    [
      'only a variation’s link has one: never a reason to keep selling',
      { vinculos: [ligado(PAI, 500), quebrado(FILHO)] },
      { pausar: null, reativar: null, desvincular: null },
    ],
    [
      'the first send did not end',
      { primeiraTerminada: false },
      { pausar: null, reativar: PRIMEIRO, desvincular: null },
    ],
    ['paused', { pausado: true }, { pausar: null, reativar: null, desvincular: null }],
  ])('off, %s', (_caso, over, esperado) => {
    expect(motivos(over)).toEqual(esperado);
  });

  type PaginaDoEnviar = Parameters<typeof motivoDoEnviarDesligadoLi>[1];
  const PRONTA: PaginaDoEnviar = { emConflito: false, usado: false, produtoSujo: false };
  const ESCOLHA = 'Escolha acima qual ficha vale.';
  const RESPONDA = 'Responda se o produto é usado.';
  const SALVE = 'Salve o produto antes: o envio usa o que está salvo.';
  /** Every reason of the page at once. */
  const NADA_PRONTO: PaginaDoEnviar = { emConflito: true, usado: null, produtoSujo: true };

  it.each<[string, Partial<RespostaAnuncioLi>, Partial<PaginaDoEnviar>, string | null]>([
    ['linked and idle', {}, {}, null],
    ['in test', { modo: MODO_LI.dryRun }, {}, null],
    ['a product the store does not have yet', { vinculos: NENHUM }, {}, null],
    // The first reason of a card with every one of them, then without that one, down the list.
    [
      'the valve closed',
      {
        modo: MODO_LI.off,
        codigo: CODIGO_ANUNCIO_ILEGIVEL_LI,
        ...rodando(enviar),
        vinculos: NENHUM,
      },
      NADA_PRONTO,
      DESLIGADO,
    ],
    [
      'an unreadable document',
      { codigo: CODIGO_ANUNCIO_ILEGIVEL_LI, ...rodando(enviar), vinculos: NENHUM },
      NADA_PRONTO,
      ILEGIVEL,
    ],
    ['any job runs', { ...rodando(pausar), vinculos: NENHUM }, NADA_PRONTO, ESPERE],
    ['a conflict', { vinculos: NENHUM }, NADA_PRONTO, ESCOLHA],
    [
      'new, and nobody said whether it is used',
      { vinculos: NENHUM },
      { ...NADA_PRONTO, emConflito: false },
      RESPONDA,
    ],
    ['the product has unsaved changes', { vinculos: NENHUM }, { produtoSujo: true }, SALVE],
    ['a job that stopped halfway: again', parou(enviar), {}, null],
    [
      'linked, and nobody said whether it is used: the store keeps its own',
      {},
      { usado: null },
      null,
    ],
    ['new, and it is used', { vinculos: NENHUM }, { usado: true }, null],
    [
      'only a variation is linked, and nobody said whether it is used: the product would be new',
      { vinculos: [semLink(PAI), ligado(FILHO, 501)] },
      { usado: null },
      RESPONDA,
    ],
    [
      'a link with a problem, and nobody said whether it is used: there is a product already',
      { vinculos: [quebrado(PAI)] },
      { usado: null },
      null,
    ],
    [
      'a link with a problem is the backend’s to judge, item by item',
      { vinculos: [quebrado(PAI)] },
      {},
      null,
    ],
  ])('off, the Enviar, %s', (_caso, over, pagina, esperado) => {
    expect(motivoDoEnviarDesligadoLi(cartao(over), { ...PRONTA, ...pagina })).toBe(esperado);
  });

  it.each<[string, Partial<RespostaAnuncioLi>, boolean]>([
    ['the valve closed', { modo: MODO_LI.off }, true],
    ['an unreadable document', { codigo: CODIGO_ANUNCIO_ILEGIVEL_LI }, true],
    ['an Enviar runs', rodando(enviar), true],
    ['a Pausar runs', rodando(pausar), true],
    ['linked and idle', {}, false],
    ['in test, a job stopped halfway', { modo: MODO_LI.dryRun, ...parou(enviar) }, false],
    ['new, with a question the page still asks', { vinculos: NENHUM }, false],
    ['a link with a problem', { vinculos: [quebrado(PAI)] }, false],
  ])('no Enviar could leave now, %s: %s', (_caso, over, esperado) => {
    expect(envioBloqueadoLi(cartao(over))).toBe(esperado);
  });
});

describe('after a click', () => {
  const ACHADOS = {
    problemas: [{ produtoId: FILHO, codigo: 'x', mensagem: 'Problema.' }],
    avisos: [{ codigo: 'n', mensagem: 'Nota.' }],
  };

  it('cartaoComEnvioIniciadoLi: what the start stored, and nothing of an older end', () => {
    const antes = cartao({
      ...falhou(enviar, COM_PROBLEMAS),
      ...ACHADOS,
      progresso: { feitos: 1, total: 2 },
      skuIncerto: 'SKU-A',
      atualizadoEm: 1_000,
      pausado: true,
    });
    const ficha = {
      categorias: [1, 2],
      marca: 5,
      destaque: true,
      usado: false,
      descricao: 'Texto',
    };
    const depois = cartaoComEnvioIniciadoLi(antes, { ficha, fichaEm: 2_000 });
    expect(depois).toEqual({
      ...antes,
      ficha,
      fichaEm: 2_000,
      fichaEnviadaEm: 2_000,
      emAndamento: true,
      estado: executando,
      acao: enviar,
      atualizadoEm: 2_000,
      progresso: null,
      skuIncerto: null,
      codigo: null,
      codigoDe: null,
      mensagem: null,
      problemas: [],
      avisos: [],
    });
    expect(intervaloDoCartaoLi({ status: 'success', data: depois, error: null })).toBe(10_000);
  });

  it.each([pausar, reativar] as const)(
    'cartaoComStatusIniciadoLi, %s: it runs, and an open Enviar error stays with the rest',
    (acao) => {
      const antes = cartao({
        ...falhou(enviar, COM_PROBLEMAS),
        ...ACHADOS,
        progresso: { feitos: 1, total: 2 },
        atualizadoEm: 1_000,
        pausado: true,
      });
      const depois = cartaoComStatusIniciadoLi(antes, acao);
      expect(depois).toEqual({
        ...antes,
        emAndamento: true,
        estado: executando,
        acao,
        progresso: null,
      });
      expect(intervaloDoCartaoLi({ status: 'success', data: depois, error: null })).toBe(10_000);
    },
  );

  it.each<[string, Partial<RespostaAnuncioLi>]>([
    ['a Pausar that failed', falhou(pausar)],
    ['an Enviar that ended well, with notes', { estado: concluido, acao: enviar }],
    ['an Enviar whose error does not read', { ...falhou(enviar), codigo: null }],
  ])('cartaoComStatusIniciadoLi: what %s left is of an older action', (_caso, fim) => {
    const antes = cartao({ ...fim, ...ACHADOS, pausado: true });
    expect(cartaoComStatusIniciadoLi(antes, pausar)).toEqual({
      ...antes,
      emAndamento: true,
      estado: executando,
      acao: pausar,
      codigo: null,
      codigoDe: null,
      mensagem: null,
      problemas: [],
      avisos: [],
    });
  });

  it.each<[string, RespostaAnuncioLi['vinculos'], 'familia' | string[], boolean]>([
    ['the family, nothing left', NENHUM, 'familia', true],
    ['the family, a variation left', [semLink(PAI), ligado(FILHO, 501)], 'familia', false],
    ['the family, a broken link left', [semLink(PAI), quebrado(FILHO)], 'familia', false],
    ['one variation, gone', [ligado(PAI, 500), semLink(FILHO)], [FILHO], true],
    ['one variation, still there', [ligado(PAI, 500), ligado(FILHO, 501)], [FILHO], false],
    ['one variation the ERP no longer has', [ligado(PAI, 500)], [FILHO], true],
  ])('semVinculoNoAlvoLi: %s', (_caso, vinculos, alvo, esperado) => {
    expect(semVinculoNoAlvoLi(cartao({ vinculos }), alvo)).toBe(esperado);
  });

  const antes = cartao({ estado: concluido, acao: pausar, atualizadoEm: 1_000 });
  const INCERTO = MENSAGEM_INICIO_ANUNCIO_LI.semConfirmacao;

  it.each<[string, RespostaAnuncioLi | null, string | null]>([
    ['it runs', cartao({ ...rodando(pausar), atualizadoEm: 2_000 }), null],
    [
      'it runs, with no stamp to compare',
      cartao({ ...rodando(pausar), atualizadoEm: 1_000 }),
      null,
    ],
    ['it ended meanwhile', cartao({ ...falhou(pausar), atualizadoEm: 2_000 }), null],
    ['nothing moved: that end is the older one', { ...antes }, INCERTO],
    ['another action moved the card', cartao({ ...rodando(enviar), atualizadoEm: 2_000 }), INCERTO],
    ['the card could not be read', null, INCERTO],
  ])('aposAcaoIncertaLi: %s', (_caso, depois, esperado) => {
    expect(aposAcaoIncertaLi(antes, depois, pausar)).toBe(esperado);
  });

  it('aposAcaoIncertaLi: the first action ever on this product ended meanwhile', () => {
    const depois = cartao({ estado: concluido, acao: pausar, atualizadoEm: 2_000 });
    expect(aposAcaoIncertaLi(cartao(), depois, pausar)).toBeNull();
  });
});

describe('intervaloDoCartaoLi', () => {
  const http = (status: number, code: string | null = null) =>
    new LojaIntegradaClientHttpError('Frase do backend.', status, code);
  const roda = { emAndamento: true };
  const parado = { emAndamento: false };

  it.each<[string, Parameters<typeof intervaloDoCartaoLi>[0], number | false]>([
    ['no answer yet', { status: 'pending', data: undefined, error: null }, false],
    ['a job runs', { status: 'success', data: roda, error: null }, 10_000],
    ['none runs', { status: 'success', data: parado, error: null }, false],
    ['none ran and the read failed', { status: 'error', data: parado, error: http(503) }, false],
    [
      'a job ran and the product is gone',
      { status: 'error', data: roda, error: http(404, CODIGO_ERRO_LI.produtoNaoEncontrado) },
      false,
    ],
    ['a job ran and the backend fails', { status: 'error', data: roda, error: http(503) }, 10_000],
    ['a job ran and the backend broke', { status: 'error', data: roda, error: http(500) }, 10_000],
    [
      'a job ran and the last status below an outage came',
      { status: 'error', data: roda, error: http(499) },
      false,
    ],
    [
      'a job ran and nobody could read the 200',
      {
        status: 'error',
        data: roda,
        error: new LojaIntegradaClientRespostaInvalidaError('formato', 200, []),
      },
      10_000,
    ],
    [
      'a job ran and the network is down',
      { status: 'error', data: roda, error: new LojaIntegradaClientNetworkError() },
      10_000,
    ],
    [
      'a job runs, and the refusal is an older read’s',
      { status: 'success', data: roda, error: http(404) },
      10_000,
    ],
  ])('%s', (_caso, estado, esperado) => {
    expect(intervaloDoCartaoLi(estado)).toBe(esperado);
  });
});

describe('a failed click', () => {
  const doClique = {
    codigosCertos: CODIGOS_CERTOS_ANUNCIO_LI,
    backendAntigo: MENSAGEM_BACKEND_SEM_ANUNCIOS_LI,
  };

  it('of every code the backend has, exactly these stand behind a 5xx', () => {
    const certos = Object.values(CODIGO_ERRO_LI).filter(
      (code) =>
        classificarFalhaLi(new LojaIntegradaClientHttpError('Frase.', 503, code), doClique)
          ?.tipo === 'certo',
    );
    expect(certos.sort()).toEqual(
      [
        CODIGO_ERRO_LI.anuncioDesligado,
        CODIGO_ERRO_LI.chamadasDesligadas,
        CODIGO_ERRO_LI.tarefasDesligadas,
        CODIGO_ERRO_LI.anuncioNaoIniciado,
        CODIGO_ERRO_LI.anuncioEmConflito,
        CODIGO_ERRO_LI.anuncioIlegivel,
      ].sort(),
    );
  });

  it('a backend older than the routes says so', () => {
    expect(classificarFalhaLi(new LojaIntegradaClientHttpError('x', 404, null), doClique)).toEqual({
      tipo: 'certo',
      mensagem: 'Este backend da Loja Integrada ainda não oferece os anúncios.',
    });
  });
});

describe('the two addresses of a store product', () => {
  it.each([
    ['https://loja.invalid/produto', 'https://loja.invalid/produto'],
    ['http://loja.invalid/produto', 'http://loja.invalid/produto'],
    ['javascript:alert(1)', null],
    ['/produto', null],
    ['qualquer texto', null],
    [null, null],
  ])('urlDaLojaLi(%s) ⇒ %s', (url, esperado) => {
    expect(urlDaLojaLi(url)).toBe(esperado);
  });

  it.each([
    [500, 'https://app.lojaintegrada.com.br/catalogo/produto/500/editar'],
    [0, null],
    [-500, null],
    [500.5, null],
    [1e21, null],
    [null, null],
  ])('urlDoPainelLi(%s) ⇒ %s', (idLi, esperado) => {
    expect(urlDoPainelLi(idLi)).toBe(esperado);
  });
});
