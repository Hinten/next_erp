/**
 * What the Loja Integrada card of a product says, and what it lets a person click (master plan step
 * 11). Pure and total over the card's answer (`respostaAnuncioLiSchema`): its codes and modes are
 * plain strings, so a word this build does not know falls to the row that promises the least.
 *
 * Nothing here writes a sentence from a code: the backend's `mensagem` stands. What is written here
 * is the situation, and why a button is off.
 */
import {
  ACAO_ANUNCIO_LI,
  type AcaoAnuncioLi,
  CODIGO_ANUNCIO_ILEGIVEL_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  type CorpoAnuncioStatusLi,
  type CorpoDesvincularLi,
  ESTADO_ANUNCIO_LI,
  type FichaAnuncioLi,
  isHttpUrl,
  MENSAGEM_INICIO_ANUNCIO_LI,
  MODO_LI,
  type RespostaAnuncioLi,
  type VinculoPublicadoLi,
} from '@delfrance/schemas';

import { LojaIntegradaClientHttpError, LojaIntegradaClientRespostaInvalidaError } from './client';

/* -------------------------------------------------------------------------- */
/*                               A failed request                              */
/* -------------------------------------------------------------------------- */

/** The 5xx codes of the card's clicks whose sentence tells the whole truth (`classificarFalhaLi`). */
export const CODIGOS_CERTOS_ANUNCIO_LI: ReadonlySet<string> = new Set<string>([
  CODIGO_ERRO_LI.anuncioDesligado,
  CODIGO_ERRO_LI.chamadasDesligadas,
  CODIGO_ERRO_LI.tarefasDesligadas,
  // The card was saved and no job runs.
  CODIGO_ERRO_LI.anuncioNaoIniciado,
  // An unlink that stopped halfway says so in its own sentence.
  CODIGO_ERRO_LI.anuncioEmConflito,
  CODIGO_ERRO_LI.anuncioIlegivel,
]);

/** A backend older than the listing routes (a 404 with no code). */
export const MENSAGEM_BACKEND_SEM_ANUNCIOS_LI =
  'Este backend da Loja Integrada ainda não oferece os anúncios.';

/* -------------------------------------------------------------------------- */
/*                               The card's words                              */
/* -------------------------------------------------------------------------- */

/** Whether a click may start a job, in test included. Any word but these two is closed. */
export function modoAbertoLi(modo: string): boolean {
  return modo === MODO_LI.on || modo === MODO_LI.dryRun;
}

type VinculoDoCartaoLi = RespostaAnuncioLi['vinculos'][number];

const NOVO: VinculoPublicadoLi['tipo'] = 'novo';
const VINCULADO: VinculoPublicadoLi['tipo'] = 'vinculado';

/** No link at all. */
export function ehNovoLi(tipo: string): boolean {
  return tipo === NOVO;
}

/** Linked to one product of the store. */
export function ehVinculadoLi(tipo: string): boolean {
  return tipo === VINCULADO;
}

/** Linked to something no job can act on: every `tipo` but the two good ones. */
export function temProblemaLi(tipo: string): boolean {
  return !ehNovoLi(tipo) && !ehVinculadoLi(tipo);
}

/** The main product's link: the first of the list. */
export function principalLi(card: RespostaAnuncioLi): VinculoDoCartaoLi {
  return card.vinculos[0] ?? { produtoId: '', tipo: NOVO, idLi: null, removido: false };
}

/** Whether any item still has a link, a broken one included. */
export function temVinculoLi(card: RespostaAnuncioLi): boolean {
  return card.vinculos.some((v) => !ehNovoLi(v.tipo));
}

/* -------------------------------------------------------------------------- */
/*                                The situation                                */
/* -------------------------------------------------------------------------- */

export interface SituacaoDoCartaoLi {
  /** The badge's word. */
  readonly selo: string;
  readonly cor: 'blue' | 'gray' | 'green' | 'orange' | 'red' | 'yellow';
  readonly texto: string | null;
  /** The list of items holds what to fix. */
  readonly abreItens: boolean;
  /** The card's own `mensagem`, `problemas` and `avisos` are still about this product. */
  readonly mostraProblemas: boolean;
}

interface PalavrasDaAcaoLi {
  readonly andando: string;
  readonly enquantoAnda: string;
  readonly parou: string;
  readonly erro: string;
  /** For an error whose own reason stands under the notes. */
  readonly erroNosAvisos: string | null;
  readonly concluido: string;
}

const PALAVRAS_DA_ACAO: ReadonlyMap<string, PalavrasDaAcaoLi> = new Map(
  Object.entries({
    enviar: {
      andando: 'Enviando',
      enquantoAnda: 'Pode sair desta página: o envio continua.',
      parou: 'O envio parou antes do fim. Clique em Enviar para continuar.',
      erro: 'O envio não terminou',
      erroNosAvisos: null,
      concluido: 'Enviado',
    },
    pausar: {
      andando: 'Pausando',
      enquantoAnda: 'Leva alguns minutos.',
      parou:
        'A pausa parou antes do fim: o produto ainda pode estar à venda. Clique em Pausar de novo.',
      erro: 'A pausa não terminou',
      erroNosAvisos:
        'O produto ainda pode estar à venda. Clique em Pausar de novo. O motivo está em Avisos.',
      concluido: 'Concluído',
    },
    reativar: {
      andando: 'Voltando à loja',
      enquantoAnda: 'Leva alguns minutos.',
      parou: 'O produto pode não ter voltado à loja. Clique em Reativar de novo.',
      erro: 'Não voltou à loja',
      erroNosAvisos: 'O produto não voltou à loja. O motivo está em Avisos.',
      concluido: 'De volta à loja',
    },
  } satisfies Record<AcaoAnuncioLi, PalavrasDaAcaoLi>),
);

const DE_OUTRA_ACAO: PalavrasDaAcaoLi = {
  andando: 'Em andamento',
  enquantoAnda: 'Leva alguns minutos.',
  parou: 'A última ação parou antes do fim.',
  erro: 'Terminou com erro',
  erroNosAvisos: null,
  concluido: 'Concluído',
};

/** ⚠️ Never "fora da loja": a product the ERP is not linked to may be on sale. */
const SEM_VINCULO_NENHUM =
  'O ERP não está ligado a nenhum produto desta loja. Se ele já está na loja, importe com «Só ' +
  'vincular» antes de enviar. Se não está, o Enviar cria o produto.';

/** An Enviar would be refused: the same unlink again finishes what is left. */
const SEM_VINCULO_NO_PRINCIPAL =
  'O produto principal está sem vínculo, mas ainda há variação vinculada. Clique em «Desvincular ' +
  'produto» para terminar e depois importe com «Só vincular».';

const PAUSADO_PELO_ERP = 'O ERP pausou este produto nesta loja.';

function situacao(
  selo: string,
  cor: SituacaoDoCartaoLi['cor'],
  texto: string | null = null,
  abreItens = false,
): SituacaoDoCartaoLi {
  return { selo, cor, texto, abreItens, mostraProblemas: true };
}

const frases = (...partes: readonly (string | null)[]) =>
  partes.filter((p) => p !== null).join(' ') || null;

/** The situation of a card nothing runs on, first match wins. */
function situacaoParadaLi(
  card: RespostaAnuncioLi,
  rotulo: (produtoId: string) => string,
): SituacaoDoCartaoLi {
  const palavras = PALAVRAS_DA_ACAO.get(card.acao ?? '') ?? DE_OUTRA_ACAO;
  const principal = principalLi(card);
  const novo = ehNovoLi(principal.tipo);
  const doEnviar = card.acao === ACAO_ANUNCIO_LI.enviar;
  const comProblemas = doEnviar && card.codigo === CODIGO_ANUNCIO_LI.comProblemas;
  const { estado } = card;

  // With no link, only an Enviar that did not get there still says something of this product: any
  // other end is of a link that is gone.
  const fimConta = !novo || doEnviar;
  const pausa = card.pausado && !novo ? PAUSADO_PELO_ERP : null;

  if (estado === ESTADO_ANUNCIO_LI.executando && fimConta) {
    return situacao('Parou sem terminar', 'orange', palavras.parou);
  }
  const ruim = card.vinculos.find((v) => temProblemaLi(v.tipo));
  if (ruim !== undefined) {
    // A main product with no link has one way out, whatever the variations are linked to.
    let texto: string | null = null;
    if (ruim === principal) {
      // ⚠️ Never the pause: nobody knows which product this link is of.
      texto =
        'O vínculo do produto principal tem um problema. Clique em «Desvincular produto» e ' +
        'importe de novo com «Só vincular».';
    } else if (!novo) {
      texto = frases(
        `O vínculo de ${rotulo(ruim.produtoId)} tem um problema. Desvincule essa variação na ` +
          'lista de itens e importe de novo com «Só vincular».',
        pausa,
      );
    }
    return situacao('Vínculo com problema', 'orange', texto, true);
  }
  if (estado === ESTADO_ANUNCIO_LI.erro && fimConta && !(novo && comProblemas)) {
    // The end's own sentence is the card's `mensagem`, unless an open Enviar error keeps its place.
    const texto = card.codigoDe === card.acao ? null : palavras.erroNosAvisos;
    return comProblemas
      ? situacao('Enviado com problemas', 'orange', frases(texto, pausa))
      : situacao(palavras.erro, 'red', frases(texto, pausa));
  }
  if (estado === ESTADO_ANUNCIO_LI.simulado && fimConta) {
    const texto =
      'Terminou em modo de teste: há mudanças que não foram gravadas na loja. Veja os avisos.';
    return situacao('Teste terminado', 'gray', frases(texto, pausa));
  }
  // Whatever is stored dates from before the unlink.
  if (novo) return { ...situacao('Sem vínculo', 'gray'), mostraProblemas: false };
  if (principal.removido) {
    return situacao(
      'Na lixeira da loja',
      'orange',
      'Na última leitura, o produto estava na lixeira da loja. Restaure no painel da loja e depois ' +
        'clique em Enviar.',
    );
  }
  // ⚠️ Before the pause: a Reativar never shows a product whose first send did not end.
  if (!card.primeiraTerminada) {
    return situacao(
      'Oculto na loja',
      'yellow',
      'O primeiro envio não terminou de mostrar o produto. Clique em Enviar com «Mostrar na loja ' +
        'quando terminar» marcado.',
    );
  }
  if (card.pausado) {
    return situacao(
      'Pausado',
      'gray',
      // What the ERP remembers: it never hears of a product shown by the store's panel.
      'O ERP tirou o produto da loja. Para voltar, clique em Reativar. Se alguém o mostrou pelo ' +
        'painel, ele pode estar à venda.',
    );
  }
  if (estado === ESTADO_ANUNCIO_LI.concluido) {
    // ⚠️ Exactly the test mode: with the valve closed, an earlier send was still a real one.
    return doEnviar && card.modo === MODO_LI.dryRun
      ? situacao('Concluído', 'gray', 'Em modo de teste, preço e estoque não são enviados.')
      : situacao(palavras.concluido, 'green');
  }
  const conferir = modoAbertoLi(card.modo) ? 'Confira a ficha antes do primeiro envio.' : null;
  return situacao('Vinculado', 'gray', frases('Este produto já existe na loja.', conferir));
}

/**
 * How this product stands in this store, in one badge and one text. `rotulo` names a variation. The
 * reason of a failure is not here: with `mostraProblemas`, the card prints the backend's own
 * sentences below.
 */
export function situacaoDoCartaoLi(
  card: RespostaAnuncioLi,
  rotulo: (produtoId: string) => string,
): SituacaoDoCartaoLi {
  if (card.codigo === CODIGO_ANUNCIO_ILEGIVEL_LI) {
    return { ...situacao('Registro ilegível', 'red', card.mensagem), mostraProblemas: false };
  }
  if (card.emAndamento) {
    const palavras = PALAVRAS_DA_ACAO.get(card.acao ?? '') ?? DE_OUTRA_ACAO;
    return situacao(palavras.andando, 'blue', palavras.enquantoAnda);
  }
  const parada = situacaoParadaLi(card, rotulo);
  if (!ehNovoLi(principalLi(card).tipo)) return parada;
  const semVinculo = temVinculoLi(card) ? SEM_VINCULO_NO_PRINCIPAL : SEM_VINCULO_NENHUM;
  return { ...parada, texto: frases(parada.texto, semVinculo) };
}

/* -------------------------------------------------------------------------- */
/*                                 The buttons                                 */
/* -------------------------------------------------------------------------- */

/** The banner of a closed valve, and the reason every button it closes is off. */
export const MENSAGEM_ANUNCIOS_DESLIGADOS_LI =
  'O envio de anúncios da Loja Integrada está desligado.';

/**
 * Whether an unlink also waits for the listing valve. It writes nothing outside the ERP, so it works
 * with the valve closed; `true` closes it together with the sends.
 */
const DESVINCULAR_SEGUE_A_VALVULA: boolean = false;

export type AcaoDoCartaoLi = CorpoAnuncioStatusLi['acao'] | 'desvincular';

const REGISTRO_ILEGIVEL = 'O registro deste anúncio não pode ser lido.';
const ESPERE = 'Espere a ação em andamento terminar.';
const DESVINCULE_ANTES = 'Desvincule o produto inteiro antes.';

/** Whether the card has this button at all; what the person may do is the page's to ask. */
export function acaoVisivelLi(acao: AcaoDoCartaoLi, card: RespostaAnuncioLi): boolean {
  if (acao === 'desvincular') return temVinculoLi(card);
  if (!ehNovoLi(principalLi(card).tipo)) return true;
  // A Pausar stops a send that is creating the product. There is nothing to bring back yet.
  return acao === ACAO_ANUNCIO_LI.pausar && card.emAndamento;
}

/** What stops every click, the valve's word counting only where `pelaValvula`. */
function motivoDeTodosLi(card: RespostaAnuncioLi, pelaValvula: boolean): string | null {
  if (pelaValvula && !modoAbertoLi(card.modo)) return MENSAGEM_ANUNCIOS_DESLIGADOS_LI;
  return card.codigo === CODIGO_ANUNCIO_ILEGIVEL_LI ? REGISTRO_ILEGIVEL : null;
}

/** Whether no Enviar could leave now, whatever the page holds. */
export function envioBloqueadoLi(card: RespostaAnuncioLi): boolean {
  return motivoDeTodosLi(card, true) !== null || card.emAndamento;
}

/**
 * Why a click would surely be refused, the first reason; `null`: the button is on. Whatever is less
 * sure is the server's to decide. A Pausar takes a running job over, and like a Reativar it looks at
 * the main product's link alone: a variation's problem never keeps a product on sale.
 */
export function motivoDesligadoLi(acao: AcaoDoCartaoLi, card: RespostaAnuncioLi): string | null {
  if (acao === 'desvincular') {
    return motivoDeTodosLi(card, DESVINCULAR_SEGUE_A_VALVULA) ?? (card.emAndamento ? ESPERE : null);
  }
  const deTodos = motivoDeTodosLi(card, true);
  if (deTodos !== null) return deTodos;
  if (card.emAndamento) {
    if (acao === ACAO_ANUNCIO_LI.reativar) return ESPERE;
    if (card.acao === ACAO_ANUNCIO_LI.pausar) return 'A pausa já está em andamento.';
  }
  if (temProblemaLi(principalLi(card).tipo)) return DESVINCULE_ANTES;
  return acao === ACAO_ANUNCIO_LI.reativar && !card.primeiraTerminada
    ? 'O primeiro envio não terminou. Clique em Enviar com «Mostrar na loja quando terminar» marcado.'
    : null;
}

/**
 * The same for the Enviar, which also waits for the page. It never takes a running job over.
 *
 * ⚠️ Nobody else asks about `usado`: without an answer the product would be created as a new one.
 */
export function motivoDoEnviarDesligadoLi(
  card: RespostaAnuncioLi,
  pagina: {
    /** Somebody changed the card under what was typed. */
    readonly emConflito: boolean;
    /** The answer on screen. */
    readonly usado: boolean | null;
    /** The product itself has unsaved changes. */
    readonly produtoSujo: boolean;
  },
): string | null {
  const deTodos = motivoDeTodosLi(card, true);
  if (deTodos !== null) return deTodos;
  if (card.emAndamento) return ESPERE;
  if (pagina.emConflito) return 'Escolha acima qual ficha vale.';
  if (ehNovoLi(principalLi(card).tipo) && pagina.usado === null) {
    return 'Responda se o produto é usado.';
  }
  return pagina.produtoSujo ? 'Salve o produto antes: o envio usa o que está salvo.' : null;
}

/* -------------------------------------------------------------------------- */
/*                              After a click                                  */
/* -------------------------------------------------------------------------- */

/** A card with nothing to say of a job that ended. */
const SEM_ACHADOS = {
  codigo: null,
  codigoDe: null,
  mensagem: null,
  problemas: [],
  avisos: [],
} satisfies Partial<RespostaAnuncioLi>;

/**
 * The card once the backend started an Enviar: what that start itself stored, one stamp for the
 * card and the job. A read that fails right after it must not leave the old situation on screen, nor
 * stop the reading.
 */
export function cartaoComEnvioIniciadoLi(
  card: RespostaAnuncioLi,
  salva: { readonly ficha: FichaAnuncioLi; readonly fichaEm: number },
): RespostaAnuncioLi {
  return {
    ...card,
    ...SEM_ACHADOS,
    ficha: salva.ficha,
    fichaEm: salva.fichaEm,
    fichaEnviadaEm: salva.fichaEm,
    emAndamento: true,
    estado: ESTADO_ANUNCIO_LI.executando,
    acao: ACAO_ANUNCIO_LI.enviar,
    atualizadoEm: salva.fichaEm,
    progresso: null,
    // The backend names the uncertain create only while no job runs.
    skuIncerto: null,
  };
}

/**
 * The same for a Pausar or a Reativar the backend queued. An open Enviar error outlives the click;
 * any other end was of an older action.
 */
export function cartaoComStatusIniciadoLi(
  card: RespostaAnuncioLi,
  acao: CorpoAnuncioStatusLi['acao'],
): RespostaAnuncioLi {
  const enviarAberto = card.codigoDe === ACAO_ANUNCIO_LI.enviar && card.codigo !== null;
  return {
    ...card,
    ...(!enviarAberto && SEM_ACHADOS),
    emAndamento: true,
    estado: ESTADO_ANUNCIO_LI.executando,
    acao,
    progresso: null,
  };
}

/** Whether nothing of what an unlink aimed at is linked any more. */
export function semVinculoNoAlvoLi(
  card: RespostaAnuncioLi,
  alvo: CorpoDesvincularLi['alvo'],
): boolean {
  return card.vinculos.every(
    (v) => ehNovoLi(v.tipo) || (alvo !== 'familia' && !alvo.includes(v.produtoId)),
  );
}

/**
 * What to say after a click whose answer was lost. `antes`: the card on screen at the click;
 * `depois`: a later one, or `null` when its read failed too. `null`: the action is there, running or
 * already ended, and the situation tells it.
 */
export function aposAcaoIncertaLi(
  antes: RespostaAnuncioLi,
  depois: RespostaAnuncioLi | null,
  acao: AcaoAnuncioLi,
): string | null {
  const comecou =
    depois !== null &&
    depois.acao === acao &&
    (depois.emAndamento || depois.atualizadoEm !== antes.atualizadoEm);
  return comecou ? null : MENSAGEM_INICIO_ANUNCIO_LI.semConfirmacao;
}

/* -------------------------------------------------------------------------- */
/*                                 The reading                                 */
/* -------------------------------------------------------------------------- */

/** One read walks the whole family, and a job lasts minutes. */
export const INTERVALO_CARTAO_LI_MS = 10_000;

/**
 * The card's `refetchInterval`: only while its last answer says a job runs. A refusal that asking
 * again cannot change stops it; an outage, or a 2xx nobody could read, does not.
 */
export function intervaloDoCartaoLi(estado: {
  readonly status: 'pending' | 'error' | 'success';
  readonly data: Pick<RespostaAnuncioLi, 'emAndamento'> | undefined;
  readonly error: unknown;
}): number | false {
  if (estado.data?.emAndamento !== true) return false;
  const { error } = estado;
  const deVez =
    estado.status === 'error' &&
    error instanceof LojaIntegradaClientHttpError &&
    !(error instanceof LojaIntegradaClientRespostaInvalidaError) &&
    error.status < 500;
  return deVez ? false : INTERVALO_CARTAO_LI_MS;
}

/* -------------------------------------------------------------------------- */
/*                                  The links                                  */
/* -------------------------------------------------------------------------- */

/** The product's public page, or `null` when the stored text is no address a browser may open. */
export function urlDaLojaLi(url: string | null): string | null {
  return isHttpUrl(url) ? url : null;
}

/** The product's page in the store's panel, for the store's own people: it asks for their login. */
export function urlDoPainelLi(idLi: number | null): string | null {
  // Its text is digits only: no sign, no fraction, no exponent.
  if (idLi === null || !Number.isSafeInteger(idLi) || idLi <= 0) return null;
  return `https://app.lojaintegrada.com.br/catalogo/produto/${String(idLi)}/editar`;
}
