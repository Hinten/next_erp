/**
 * The card a person fills in for one product in one Loja Integrada store, before it is sent (master
 * plan step 11): what was typed, what somebody else saved meanwhile, and the body of the Enviar.
 * Pure and total.
 *
 * ⚠️ Whether two cards are the same is always the shared comparison's answer, listed in
 * `packages/config-eslint/rules/equivalence-fold-inventory.test.js`.
 */
import {
  ACAO_ANUNCIO_LI,
  camposDiferentesFichaLi,
  comporDescricaoLi,
  type CorpoPublicarLi,
  type DescricaoCompostaLi,
  type FichaAnuncioLi,
  mesmaFichaLi,
  type RespostaAnuncioLi,
  type TabelaDaDescricaoLi,
  textoEmBrancoLi,
} from '@delfrance/schemas';

import { aposAcaoIncertaLi, ehNovoLi, ehVinculadoLi, principalLi } from './anuncio';

/* -------------------------------------------------------------------------- */
/*                              What a person typed                            */
/* -------------------------------------------------------------------------- */

/** Values typed over a stored card, not sent yet. */
export interface EdicaoFichaLi {
  readonly valores: FichaAnuncioLi;
  /** The stored card the typing began on. */
  readonly base: Pick<RespostaAnuncioLi, 'ficha' | 'fichaEm'>;
}

/**
 * The edit, while it still says something: `null` once its values are those it began on, or those
 * stored now. Undone by hand, sent by a click whose answer was lost, saved the same by somebody else:
 * nothing is left to send. ⚠️ A dead edit is to be forgotten: a later save would wake it up.
 */
export function edicaoVivaLi(
  card: RespostaAnuncioLi,
  edicao: EdicaoFichaLi | null,
): EdicaoFichaLi | null {
  if (edicao === null) return null;
  const { valores, base } = edicao;
  return mesmaFichaLi(valores, card.ficha) || mesmaFichaLi(valores, base.ficha) ? null : edicao;
}

const baseDoCartaoLi = ({ ficha, fichaEm }: RespostaAnuncioLi): EdicaoFichaLi['base'] => ({
  ficha,
  fichaEm,
});

/** The edit after one more change. Only the first one takes the stored card as its base. */
export function editarFichaLi(
  card: RespostaAnuncioLi,
  edicao: EdicaoFichaLi | null,
  mudanca: Partial<FichaAnuncioLi>,
): EdicaoFichaLi {
  const viva = edicaoVivaLi(card, edicao);
  return {
    valores: { ...(viva?.valores ?? card.ficha), ...mudanca },
    base: viva?.base ?? baseDoCartaoLi(card),
  };
}

/**
 * The fields of the stored card that changed since the typing began: somebody has to say which card
 * is right. Empty: no conflict. ⚠️ It looks at the values, never at the stamps: a save of the same
 * values moves the stamp, and before the first save a job may change the values with no stamp at all.
 */
export function conflitoDaFichaLi(
  card: RespostaAnuncioLi,
  edicao: EdicaoFichaLi | null,
): readonly (keyof FichaAnuncioLi)[] {
  const viva = edicaoVivaLi(card, edicao);
  return viva === null ? [] : camposDiferentesFichaLi(viva.base.ficha, card.ficha);
}

/**
 * A conflict settled for the person: the fields typed in stay, every other one is the stored card's,
 * so another person's change to a field nobody touched here is never undone.
 */
export function juntarFichaLi(card: RespostaAnuncioLi, edicao: EdicaoFichaLi): EdicaoFichaLi {
  const { valores, base } = edicao;
  const digitados = new Set(camposDiferentesFichaLi(base.ficha, valores));
  const de = (campo: keyof FichaAnuncioLi) => (digitados.has(campo) ? valores : card.ficha);
  return {
    valores: {
      categorias: de('categorias').categorias,
      marca: de('marca').marca,
      destaque: de('destaque').destaque,
      usado: de('usado').usado,
      descricao: de('descricao').descricao,
    },
    base: baseDoCartaoLi(card),
  };
}

/** What a person typed and chose on one card. A started Enviar takes all of it but `mostrar`. */
export interface RascunhoCartaoLi {
  readonly edicao: EdicaoFichaLi | null;
  /** "Mostrar na loja quando terminar"; `null`: nobody touched it. */
  readonly mostrar: boolean | null;
  /** The SKU that "Já procurei no painel" was marked for. */
  readonly skuProcurado: string | null;
}

export const SEM_RASCUNHO_LI: RascunhoCartaoLi = {
  edicao: null,
  mostrar: null,
  skuProcurado: null,
};

/** The word about one SKU: said of another one than the card asks for, it is no word at all. */
const palavraVivaLi = (card: RespostaAnuncioLi, skuProcurado: string | null) =>
  skuProcurado === card.skuIncerto ? skuProcurado : null;

/**
 * The draft without what the card has outrun: a dead edit, and the word about a SKU the card does
 * not ask for now. The same object when there is nothing to drop. ⚠️ To be stored, never only shown:
 * a later card would wake both of them up, and an old "Já procurei" allows a second product.
 */
export function rascunhoVivoLi(
  card: RespostaAnuncioLi,
  rascunho: RascunhoCartaoLi,
): RascunhoCartaoLi {
  const edicao = edicaoVivaLi(card, rascunho.edicao);
  const skuProcurado = palavraVivaLi(card, rascunho.skuProcurado);
  return edicao === rascunho.edicao && skuProcurado === rascunho.skuProcurado
    ? rascunho
    : { ...rascunho, edicao, skuProcurado };
}

/** What the produto's save says instead of leaving the page: only the Enviar takes what was typed. */
export const MENSAGEM_FICHA_LI_PENDENTE =
  'A aba Loja Integrada tem alterações não enviadas: use «Enviar» ou «Desfazer alterações». O que ' +
  'você alterou no produto já foi salvo.';

/** Saved by a click that started no Enviar: a start stamps the card and the job with one clock. */
export function digitadaENaoEnviadaLi(card: RespostaAnuncioLi): boolean {
  const { fichaEm, atualizadoEm } = card;
  return fichaEm !== null && (atualizadoEm === null || fichaEm > atualizadoEm);
}

/* -------------------------------------------------------------------------- */
/*                                  The Enviar                                 */
/* -------------------------------------------------------------------------- */

/** The body of an Enviar: the values on screen, over the stored card the person has seen. */
export function corpoDoEnviarLi(pedido: {
  readonly contaId: string;
  readonly produtoId: string;
  readonly card: RespostaAnuncioLi;
  readonly edicao: EdicaoFichaLi | null;
  readonly opcoes: CorpoPublicarLi['opcoes'];
  /** The SKU the person says is not in the store. */
  readonly skuProcurado: string | null;
}): CorpoPublicarLi {
  const { contaId, produtoId, card, opcoes, skuProcurado } = pedido;
  const viva = edicaoVivaLi(card, pedido.edicao);
  const { categorias, marca, destaque, usado, descricao } = viva?.valores ?? card.ficha;
  // ⚠️ Over a conflict goes the stamp the typing began on: another person's save is then refused by
  // the backend, never overwritten.
  const vista = viva !== null && conflitoDaFichaLi(card, viva).length > 0 ? viva.base : card;
  return {
    contaId,
    produtoId,
    ficha: {
      categorias: categorias?.length === 0 ? null : categorias,
      marca,
      destaque,
      usado,
      descricao: textoEmBrancoLi(descricao) ? null : descricao,
    },
    fichaVistaEm: vista.fichaEm,
    opcoes,
    confirmouAusencia: palavraVivaLi(card, skuProcurado),
  };
}

/**
 * What to say after an Enviar whose answer was lost: `aposAcaoIncertaLi`, plus the one end it cannot
 * see. `enviada`: the card the click sent.
 *
 * A save that moved the card's stamp and not the job's is only ever written with a refusal, and the
 * refusal's own sentence was lost with the answer.
 */
export function aposEnviarIncertoLi(
  antes: RespostaAnuncioLi,
  depois: RespostaAnuncioLi | null,
  enviada: FichaAnuncioLi,
): string | null {
  const incerta = aposAcaoIncertaLi(antes, depois, ACAO_ANUNCIO_LI.enviar);
  if (incerta === null) return null;
  const recusada =
    depois !== null &&
    depois.fichaEm !== antes.fichaEm &&
    depois.atualizadoEm === antes.atualizadoEm &&
    mesmaFichaLi(depois.ficha, enviada);
  return recusada
    ? 'A resposta se perdeu. A ficha foi guardada, mas o envio não começou: clique em Enviar de ' +
        'novo para ver o motivo.'
    : `${incerta} Clique em Atualizar para ver a situação.`;
}

/* -------------------------------------------------------------------------- */
/*                        The description and the photos that go               */
/* -------------------------------------------------------------------------- */

type TextoCompostoLi = Extract<DescricaoCompostaLi, { tipo: 'texto' }>;

const DE_QUEM_E: Record<Exclude<TextoCompostoLi['base'], 'nenhuma'>, string> = {
  propria: 'Vai o texto desta ficha',
  erp: 'Vai a descrição do ERP',
};

const COM_A_TABELA: Record<TextoCompostoLi['tabela'], string> = {
  adicionada: ', com a tabela de medidas no fim.',
  'ja-no-texto': '. A tabela de medidas já está no texto.',
  'sem-tabela': '.',
};

function tabelaDoCartaoLi({ tipo, texto }: RespostaAnuncioLi['tabela']): TabelaDaDescricaoLi {
  if (tipo === 'tabela') return { tipo, texto };
  // A word this build does not know is a chart nobody can read, never "no chart".
  return tipo === 'sem-tabela' ? { tipo } : { tipo: 'nao-encontrada' };
}

/** Which description an Enviar would take, in one line, with `propria` as this store's own text. */
export function resumoDaDescricaoLi(card: RespostaAnuncioLi, propria: string | null): string {
  const novo = ehNovoLi(principalLi(card).tipo);
  const composta = comporDescricaoLi(
    { propria, erp: card.descricaoErp, tabela: tabelaDoCartaoLi(card.tabela) },
    novo,
  );
  switch (composta.tipo) {
    case 'texto':
      return composta.base === 'nenhuma'
        ? 'Vai só a tabela de medidas.'
        : DE_QUEM_E[composta.base] + COM_A_TABELA[composta.tabela];
    case 'sem-texto':
      return novo
        ? 'Sem texto no ERP e nesta ficha: o produto vai sem descrição.'
        : 'Sem texto no ERP e nesta ficha: a loja mantém a descrição que tem.';
    case 'tabela-nao-encontrada':
      return novo
        ? 'A tabela de medidas deste produto não foi encontrada. Corrija no produto antes de enviar.'
        : 'A tabela de medidas deste produto não foi encontrada: a descrição e as fotos da loja ' +
            'ficam como estão.';
  }
}

/**
 * What an Enviar does with the photos. `troca`: it takes away the ones the store shows, whoever put
 * them there. Until the first send has shown the product, only the ERP's own are ever taken away.
 */
export function resumoDasFotosLi(card: RespostaAnuncioLi): {
  readonly texto: string;
  readonly troca: boolean;
} {
  const n = card.fotosErp;
  const vinculado = ehVinculadoLi(principalLi(card).tipo);
  if (vinculado && tabelaDoCartaoLi(card.tabela).tipo === 'nao-encontrada') {
    const texto =
      'A descrição e as fotos da loja não mudam enquanto a tabela de medidas não for encontrada.';
    return { texto, troca: false };
  }
  if (n === 0) {
    const texto = vinculado
      ? 'Sem fotos no ERP: as da loja ficam.'
      : 'Sem fotos no ERP: o produto vai sem foto.';
    return { texto, troca: false };
  }
  if (vinculado && card.primeiraTerminada) {
    const texto =
      `As fotos do ERP (${String(n)}) substituem TODAS as fotos da loja, inclusive as que foram ` +
      'postas pelo painel.';
    return { texto, troca: true };
  }
  return { texto: n === 1 ? 'Vai 1 foto do ERP.' : `Vão ${String(n)} fotos do ERP.`, troca: false };
}
