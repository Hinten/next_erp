import { describe, expect, it } from 'vitest';
import {
  ACAO_ANUNCIO_LI,
  corpoPublicarLiSchema,
  ESTADO_ANUNCIO_LI,
  type FichaAnuncioLi,
  type RespostaAnuncioLi,
} from '@delfrance/schemas';

import {
  respostaAnuncioLiFalsa as cartao,
  semVinculoLi as semLink,
  PAI_LI as PAI,
  vinculadoLi as ligado,
  vinculoComProblemaLi as quebrado,
} from '@/lib/testing/respostaAnuncioLiFalsa';

import {
  aposEnviarIncertoLi,
  conflitoDaFichaLi,
  corpoDoEnviarLi,
  digitadaENaoEnviadaLi,
  edicaoVivaLi,
  editarFichaLi,
  juntarFichaLi,
  type RascunhoCartaoLi,
  rascunhoVivoLi,
  resumoDaDescricaoLi,
  resumoDasFotosLi,
  SEM_RASCUNHO_LI,
  type EdicaoFichaLi,
} from './fichaAnuncio';

/**
 * What a person types on the listing card, and the body it becomes (master plan step 11). Every
 * value is invented; no request leaves this file, for nothing here makes one.
 */

const GUARDADA: FichaAnuncioLi = {
  categorias: [1, 2],
  marca: 5,
  destaque: null,
  usado: false,
  descricao: null,
};

/** The stored card, saved at 1,000, with what a later save changed. */
const guardado = (mudou: Partial<FichaAnuncioLi> = {}, fichaEm: number | null = 1_000) =>
  cartao({ ficha: { ...GUARDADA, ...mudou }, fichaEm });
const CARD = guardado();

const digitar = (mudanca: Partial<FichaAnuncioLi>, card: RespostaAnuncioLi = CARD) =>
  editarFichaLi(card, null, mudanca);

describe('editarFichaLi', () => {
  it('the first change starts from the card on screen, stamp included', () => {
    expect(digitar({ marca: 6 })).toEqual({
      valores: { ...GUARDADA, marca: 6 },
      base: { ficha: GUARDADA, fichaEm: 1_000 },
    });
  });

  it('a later change keeps what was typed, and the base stays where the typing began', () => {
    const depois = guardado({ descricao: 'De outra pessoa' }, 2_000);
    expect(editarFichaLi(depois, digitar({ marca: 6 }), { usado: true })).toEqual({
      valores: { ...GUARDADA, marca: 6, usado: true },
      base: { ficha: GUARDADA, fichaEm: 1_000 },
    });
  });

  it('over an edit that says nothing any more, it starts again from the card on screen', () => {
    const salva = guardado({ marca: 6 }, 2_000);
    expect(editarFichaLi(salva, digitar({ marca: 6 }), { usado: true })).toEqual({
      valores: { ...GUARDADA, marca: 6, usado: true },
      base: { ficha: { ...GUARDADA, marca: 6 }, fichaEm: 2_000 },
    });
  });
});

describe('edicaoVivaLi: is there typed text?', () => {
  it('nothing typed ⇒ none', () => {
    expect(edicaoVivaLi(CARD, null)).toBeNull();
  });

  it('typed ⇒ that edit, also over a card somebody else saved', () => {
    const edicao = digitar({ marca: 6 });
    expect(edicaoVivaLi(CARD, edicao)).toBe(edicao);
    expect(edicaoVivaLi(guardado({ marca: 7 }, 2_000), edicao)).toBe(edicao);
  });

  it('undone by hand ⇒ none, though the stored card moved on', () => {
    const desfeita = editarFichaLi(CARD, digitar({ marca: 6 }), { marca: 5 });
    expect(edicaoVivaLi(CARD, desfeita)).toBeNull();
    expect(edicaoVivaLi(guardado({ marca: 7 }, 2_000), desfeita)).toBeNull();
  });

  it('the card now holds the same values, whoever saved them ⇒ none', () => {
    expect(edicaoVivaLi(guardado({ marca: 6 }, 2_000), digitar({ marca: 6 }))).toBeNull();
  });

  it('EQUAL: an emptied description is no edit', () => {
    expect(edicaoVivaLi(CARD, digitar({ descricao: '' }))).toBeNull();
  });

  it.each<[string, Partial<FichaAnuncioLi>]>([
    ['one space', { descricao: ' ' }],
    ['the categories in another order', { categorias: [2, 1] }],
  ])('NEAR-MISS: %s is an edit', (_caso, mudanca) => {
    expect(edicaoVivaLi(CARD, digitar(mudanca))).not.toBeNull();
  });

  it('NEAR-MISS: null and false are different answers', () => {
    expect(edicaoVivaLi(CARD, digitar({ destaque: false }))).not.toBeNull();
    expect(edicaoVivaLi(CARD, digitar({ usado: null }))).not.toBeNull();
  });
});

describe('conflitoDaFichaLi: what changed under the typed text', () => {
  const marca6 = digitar({ marca: 6 });

  it.each<[string, RespostaAnuncioLi, EdicaoFichaLi | null, (keyof FichaAnuncioLi)[]]>([
    ['nothing typed, whatever was saved', guardado({ marca: 7 }, 2_000), null, []],
    ['typed, and nobody saved', CARD, marca6, []],
    [
      'another person’s save: the fields THEY changed, not the typed one',
      guardado({ usado: true, descricao: 'De outra pessoa' }, 2_000),
      marca6,
      ['usado', 'descricao'],
    ],
    ['the same field, to another value', guardado({ marca: 7 }, 2_000), marca6, ['marca']],
    ['a new stamp over the values the typing began on', guardado({}, 2_000), marca6, []],
    ['somebody saved exactly what was typed', guardado({ marca: 6 }, 2_000), marca6, []],
    [
      'values a job changed on a card nobody saved yet: there is no stamp to compare',
      guardado({ usado: true }, null),
      digitar({ marca: 6 }, guardado({}, null)),
      ['usado'],
    ],
  ])('%s', (_caso, card, edicao, campos) => {
    expect(conflitoDaFichaLi(card, edicao)).toEqual(campos);
  });
});

describe('juntarFichaLi: keep what I typed', () => {
  it('the typed fields stay, the others are the other person’s, and the conflict is over', () => {
    const card = guardado({ marca: 7, descricao: 'De outra pessoa' }, 2_000);
    const junta = juntarFichaLi(card, digitar({ marca: 6 }));
    expect(junta).toEqual({
      valores: { ...GUARDADA, marca: 6, descricao: 'De outra pessoa' },
      base: { ficha: card.ficha, fichaEm: 2_000 },
    });
    expect(conflitoDaFichaLi(card, junta)).toEqual([]);
  });

  const TODA: FichaAnuncioLi = {
    categorias: null,
    marca: null,
    destaque: true,
    usado: true,
    descricao: 'Texto',
  };
  it.each(Object.keys(TODA) as (keyof FichaAnuncioLi)[])(
    'typed in %s alone: every other field is the stored card’s',
    (campo) => {
      const deOutra: FichaAnuncioLi = {
        categorias: [3],
        marca: 9,
        destaque: false,
        usado: null,
        descricao: 'De outra pessoa',
      };
      const junta = juntarFichaLi(guardado(deOutra, 2_000), digitar({ [campo]: TODA[campo] }));
      expect(junta.valores).toEqual({ ...deOutra, [campo]: TODA[campo] });
    },
  );

  it('two people who typed the same leave nothing to send', () => {
    const card = guardado({ marca: 6, usado: true }, 2_000);
    expect(edicaoVivaLi(card, juntarFichaLi(card, digitar({ marca: 6 })))).toBeNull();
  });
});

describe('rascunhoVivoLi: what the card has outrun is dropped', () => {
  const INCERTO = cartao({ ...CARD, skuIncerto: 'SKU-A' });
  const TUDO: RascunhoCartaoLi = {
    edicao: digitar({ marca: 6 }),
    mostrar: false,
    skuProcurado: 'SKU-A',
  };

  it('nothing outrun: the very same object, so storing it again changes nothing', () => {
    expect(rascunhoVivoLi(INCERTO, TUDO)).toBe(TUDO);
    expect(rascunhoVivoLi(CARD, SEM_RASCUNHO_LI)).toBe(SEM_RASCUNHO_LI);
  });

  it.each<[string, RespostaAnuncioLi, Partial<RascunhoCartaoLi>]>([
    [
      'a dead edit',
      cartao({ ...INCERTO, ficha: { ...GUARDADA, marca: 6 }, fichaEm: 2_000 }),
      { edicao: null },
    ],
    [
      'the word about a SKU the card no longer asks for',
      { ...INCERTO, skuIncerto: null },
      { skuProcurado: null },
    ],
    [
      'the word about one SKU when the card asks for another',
      { ...INCERTO, skuIncerto: 'SKU-B' },
      { skuProcurado: null },
    ],
  ])('%s goes, and the rest stays', (_caso, card, saiu) => {
    expect(rascunhoVivoLi(card, TUDO)).toEqual({ ...TUDO, ...saiu });
  });

  it('NEAR-MISS: an edit in conflict is alive, whatever the stored card became', () => {
    const mudou = guardado({ marca: 7 }, 2_000);
    const rascunho = { ...SEM_RASCUNHO_LI, edicao: digitar({ marca: 6 }) };
    expect(rascunhoVivoLi(mudou, rascunho)).toBe(rascunho);
  });
});

describe('digitadaENaoEnviadaLi', () => {
  it.each<[string, Partial<RespostaAnuncioLi>, boolean]>([
    ['nobody saved the card', {}, false],
    ['nobody saved it, and a Pausar ran', { atualizadoEm: 1_000 }, false],
    ['saved, and no job ever ran', { fichaEm: 1_000 }, true],
    [
      'saved after the last Enviar',
      { fichaEm: 2_000, fichaEnviadaEm: 1_000, atualizadoEm: 1_500 },
      true,
    ],
    [
      '⚠️ saved after the last Enviar, and a Pausar ran since: still not sent',
      { fichaEm: 2_000, fichaEnviadaEm: 1_000, atualizadoEm: 3_000 },
      true,
    ],
    ['saved, never sent, and a Pausar ran since', { fichaEm: 1_000, atualizadoEm: 3_000 }, true],
    [
      'saved after the last Enviar, by a server whose clock is behind',
      { fichaEm: 900, fichaEnviadaEm: 1_000, atualizadoEm: 1_500 },
      true,
    ],
    [
      'the start of the Enviar that took it',
      { fichaEm: 1_000, fichaEnviadaEm: 1_000, atualizadoEm: 1_000 },
      false,
    ],
    [
      'the Enviar that took it went on, or a Pausar ran since',
      { fichaEm: 1_000, fichaEnviadaEm: 1_000, atualizadoEm: 2_000 },
      false,
    ],
    [
      'an unlink kept a card nobody saved, after an Enviar',
      { fichaEnviadaEm: 1_000, atualizadoEm: 1_500 },
      false,
    ],
  ])('%s', (_caso, card, esperado) => {
    expect(digitadaENaoEnviadaLi(cartao(card))).toBe(esperado);
  });
});

describe('corpoDoEnviarLi', () => {
  const corpo = (over: Partial<Parameters<typeof corpoDoEnviarLi>[0]> = {}) => {
    const pedido = {
      contaId: 'conta-1',
      produtoId: PAI,
      card: CARD,
      edicao: null,
      opcoes: { mostrar: true, baixarPreco: false },
      skuProcurado: null,
      ...over,
    };
    const montado = corpoDoEnviarLi(pedido);
    // What the route takes, with nothing it would have to fill in.
    expect(corpoPublicarLiSchema.parse(montado)).toEqual(montado);
    return montado;
  };

  it('nothing typed: the stored card, whole, with its own stamp', () => {
    expect(corpo()).toEqual({
      contaId: 'conta-1',
      produtoId: PAI,
      ficha: GUARDADA,
      fichaVistaEm: 1_000,
      opcoes: { mostrar: true, baixarPreco: false },
      confirmouAusencia: null,
    });
  });

  it('a card nobody saved yet has no stamp', () => {
    expect(corpo({ card: guardado({}, null) }).fichaVistaEm).toBeNull();
  });

  it('the typed values, and the options as they were chosen', () => {
    const opcoes = { mostrar: false, baixarPreco: true };
    const montado = corpo({ edicao: digitar({ marca: 6, descricao: 'Texto' }), opcoes });
    expect(montado.ficha).toEqual({ ...GUARDADA, marca: 6, descricao: 'Texto' });
    expect(montado.opcoes).toEqual(opcoes);
  });

  it('typed text undone by hand sends the stored card, not the one it began on', () => {
    const card = guardado({ marca: 7 }, 2_000);
    const { ficha, fichaVistaEm } = corpo({ card, edicao: digitar({}) });
    expect({ ficha, fichaVistaEm }).toEqual({ ficha: card.ficha, fichaVistaEm: 2_000 });
  });

  it.each<[string, Partial<FichaAnuncioLi>, Partial<FichaAnuncioLi>]>([
    ['no category picked', { categorias: [] }, { categorias: null }],
    ['a description of spaces', { descricao: ' \n ' }, { descricao: null }],
    ['a description of empty tags', { descricao: '<p><br/></p>' }, { descricao: null }],
    ['NEAR-MISS: one letter', { descricao: ' a ' }, { descricao: ' a ' }],
    ['NEAR-MISS: "no" is an answer', { destaque: false }, { destaque: false }],
  ])('%s', (_caso, digitado, enviado) => {
    expect(corpo({ edicao: digitar(digitado) }).ficha).toEqual({ ...GUARDADA, ...enviado });
  });

  it.each<[string, RespostaAnuncioLi, number]>([
    [
      'the stored values are still those the typing began on: the NEW stamp',
      guardado({}, 2_000),
      2_000,
    ],
    [
      'another person changed them: the old one, for the backend to refuse',
      guardado({ usado: true }, 2_000),
      1_000,
    ],
  ])('the stamp of typed text, %s', (_caso, card, esperado) => {
    expect(corpo({ card, edicao: digitar({ marca: 6 }) }).fichaVistaEm).toBe(esperado);
  });

  it.each<[string, string | null, string | null, string | null]>([
    ['the SKU the card names', 'SKU-A', 'SKU-A', 'SKU-A'],
    ['another SKU than the one that was looked for', 'SKU-B', 'SKU-A', null],
    ['no box ticked', 'SKU-A', null, null],
    ['the card names none any more', null, 'SKU-A', null],
  ])('the person’s word that a SKU is not in the store: %s', (_c, skuIncerto, procurado, vai) => {
    const card = { ...CARD, skuIncerto };
    expect(corpo({ card, skuProcurado: procurado }).confirmouAusencia).toBe(vai);
  });
});

describe('aposEnviarIncertoLi', () => {
  const { enviar, pausar } = ACAO_ANUNCIO_LI;
  const { concluido, executando } = ESTADO_ANUNCIO_LI;
  const ENVIADA: FichaAnuncioLi = { ...GUARDADA, marca: 6 };
  const antes = cartao({
    ficha: GUARDADA,
    fichaEm: 1_000,
    fichaEnviadaEm: 1_000,
    estado: concluido,
    acao: enviar,
    atualizadoEm: 1_500,
  });
  const NAO_COMECOU =
    'A resposta se perdeu. A ficha foi guardada, mas o envio não começou: clique em Enviar de novo ' +
    'para ver o motivo.';
  const NAO_SE_SABE =
    'Não foi possível confirmar: a ação pode ter entrado na fila. Repetir é seguro. Clique em ' +
    'Atualizar para ver a situação.';

  const salva = { ...antes, ficha: ENVIADA, fichaEm: 2_000 };
  const levada = { ...salva, fichaEnviadaEm: 2_000 };
  it.each<[string, RespostaAnuncioLi | null, string | null]>([
    ['it runs', { ...levada, emAndamento: true, estado: executando, atualizadoEm: 2_000 }, null],
    ['it ended meanwhile', { ...levada, atualizadoEm: 3_000 }, null],
    ['the card was saved, and no Enviar took it', salva, NAO_COMECOU],
    ['no trace of the click', { ...antes }, NAO_SE_SABE],
    ['another person’s save', { ...salva, ficha: { ...GUARDADA, marca: 7 } }, NAO_SE_SABE],
    ['the same values as before, and no save', { ...antes, ficha: ENVIADA }, NAO_SE_SABE],
    [
      'the card was saved, no Enviar took it, and a Pausar ran since',
      { ...salva, acao: pausar, atualizadoEm: 3_000 },
      NAO_COMECOU,
    ],
    [
      'NEAR-MISS: the Enviar took the card, and a Pausar took its place',
      { ...levada, acao: pausar, atualizadoEm: 3_000 },
      NAO_SE_SABE,
    ],
    ['the card could not be read', null, NAO_SE_SABE],
  ])('%s', (_caso, depois, esperado) => {
    expect(aposEnviarIncertoLi(antes, depois, ENVIADA)).toBe(esperado);
  });

  it('the first click ever on this product, refused', () => {
    const depois = cartao({ ficha: ENVIADA, fichaEm: 2_000, acao: enviar, estado: 'rascunho' });
    expect(aposEnviarIncertoLi(cartao(), depois, ENVIADA)).toBe(NAO_COMECOU);
  });
});

describe('resumoDaDescricaoLi', () => {
  const NOVO = [semLink(PAI)];
  const LIGADO = [ligado(PAI, 500)];
  const TABELA = { tipo: 'tabela', texto: 'Busto 90' };
  const SEM_TABELA = { tipo: 'sem-tabela', texto: null };

  it.each<[string, Partial<RespostaAnuncioLi>, string | null, string]>([
    [
      'this card’s text',
      { tabela: SEM_TABELA, descricaoErp: 'Do ERP' },
      'Meu',
      'Vai o texto desta ficha.',
    ],
    [
      'the ERP’s text',
      { tabela: SEM_TABELA, descricaoErp: 'Do ERP' },
      null,
      'Vai a descrição do ERP.',
    ],
    [
      'a blank text of the card is none',
      { tabela: SEM_TABELA, descricaoErp: 'Do ERP' },
      '<p></p>',
      'Vai a descrição do ERP.',
    ],
    [
      'the chart goes after it',
      { tabela: TABELA },
      'Meu',
      'Vai o texto desta ficha, com a tabela de medidas no fim.',
    ],
    [
      'the text already holds the chart',
      { tabela: TABELA, descricaoErp: 'Do ERP\nBusto 90' },
      null,
      'Vai a descrição do ERP. A tabela de medidas já está no texto.',
    ],
    [
      'a new product with only a chart',
      { vinculos: NOVO, tabela: TABELA },
      null,
      'Vai só a tabela de medidas.',
    ],
    [
      'no text, linked: a chart alone changes nothing',
      { vinculos: LIGADO, tabela: TABELA },
      null,
      'Sem texto no ERP e nesta ficha: a loja mantém a descrição que tem.',
    ],
    [
      'no text, new',
      { vinculos: NOVO, tabela: SEM_TABELA },
      null,
      'Sem texto no ERP e nesta ficha: o produto vai sem descrição.',
    ],
    [
      'no text, and a link with a problem: a product is there, and keeps its own',
      { vinculos: [quebrado(PAI)], tabela: SEM_TABELA },
      null,
      'Sem texto no ERP e nesta ficha: a loja mantém a descrição que tem.',
    ],
    [
      'the chart cannot be read, linked, whatever text there is',
      { vinculos: LIGADO, tabela: { tipo: 'nao-encontrada', texto: null } },
      'Meu',
      'A tabela de medidas deste produto não foi encontrada: a descrição e as fotos da loja ficam como estão.',
    ],
    [
      'the chart cannot be read, new',
      { vinculos: NOVO, tabela: { tipo: 'nao-encontrada', texto: null } },
      'Meu',
      'A tabela de medidas deste produto não foi encontrada. Corrija no produto antes de enviar.',
    ],
    [
      'a word for the chart this build does not know, never "no chart"',
      { vinculos: LIGADO, tabela: { tipo: 'palavra-nova', texto: 'Busto 90' } },
      'Meu',
      'A tabela de medidas deste produto não foi encontrada: a descrição e as fotos da loja ficam como estão.',
    ],
  ])('%s', (_caso, over, propria, esperado) => {
    expect(resumoDaDescricaoLi(cartao(over), propria)).toBe(esperado);
  });
});

describe('resumoDasFotosLi', () => {
  const NOVO = { vinculos: [semLink(PAI)] };
  const PRIMEIRO = { primeiraTerminada: false };
  const TABELA_PERDIDA = { tabela: { tipo: 'nao-encontrada', texto: null } };
  const PARADAS =
    'A descrição e as fotos da loja não mudam enquanto a tabela de medidas não for encontrada.';

  it.each<[string, Partial<RespostaAnuncioLi>, string, boolean]>([
    [
      'linked: whatever the store shows is taken away',
      { fotosErp: 3 },
      'As fotos do ERP (3) substituem TODAS as fotos da loja, inclusive as que foram postas pelo painel.',
      true,
    ],
    ['linked, none in the ERP', { fotosErp: 0 }, 'Sem fotos no ERP: as da loja ficam.', false],
    [
      'the first send has not shown it yet: the store’s own photos stay',
      { fotosErp: 3, ...PRIMEIRO },
      'Vão 3 fotos do ERP.',
      false,
    ],
    ['the chart cannot be read, linked', { fotosErp: 3, ...TABELA_PERDIDA }, PARADAS, false],
    [
      'a word for the chart this build does not know, linked',
      { fotosErp: 0, tabela: { tipo: 'palavra-nova', texto: 'Busto 90' } },
      PARADAS,
      false,
    ],
    ['new', { ...NOVO, fotosErp: 2 }, 'Vão 2 fotos do ERP.', false],
    ['new, one photo', { ...NOVO, fotosErp: 1 }, 'Vai 1 foto do ERP.', false],
    [
      'new, none in the ERP',
      { ...NOVO, fotosErp: 0 },
      'Sem fotos no ERP: o produto vai sem foto.',
      false,
    ],
    [
      'new, and the chart cannot be read: nothing of the store’s to keep',
      { ...NOVO, fotosErp: 1, ...TABELA_PERDIDA },
      'Vai 1 foto do ERP.',
      false,
    ],
  ])('%s', (_caso, over, texto, troca) => {
    expect(resumoDasFotosLi(cartao(over))).toEqual({ texto, troca });
  });
});
