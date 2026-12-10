/**
 * The edit body of an Enviar: the store's own detail with the ERP-owned fields laid over it. Every
 * rule has a refusing case and a passing neighbour. Invented values only.
 */
import {
  liProdutoCompletoDetalheSchema,
  montarProdutoAlteradoLi,
} from '@delfrance/integrations-loja-integrada';
import {
  type DescricaoCompostaLi,
  type FichaAnuncioLi,
  type MedidasLi,
  camposDiferentesLi,
  medidasDoMembroLi,
  valoresDoErpLi,
} from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { valoresDoCorpoLi, valoresDoProdutoLi } from '../core/corpoAnuncioLi';
import type { DocData } from '../testing/fakeDb';
import {
  GRADE_ANUNCIO_LI,
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  edicaoDoFilhoLi,
  edicaoDoPaiLi,
  filhoNaLojaLi,
  paiNaLojaLi,
} from '../testing/lojaAnuncioLi';
import {
  type ErpDoFilhoLi,
  type ErpDoPaiLi,
  edicaoErpDoFilhoLi,
  edicaoErpDoPaiLi,
} from './corpoEdicao';

/** A detail as the package hands it over. `sem` are missing from the answer. */
function lido(detalhe: DocData, sem: readonly string[] = []) {
  const chaves = Object.entries(detalhe).filter(([k]) => !sem.includes(k));
  return liProdutoCompletoDetalheSchema.parse(Object.fromEntries(chaves));
}

const MEDIDAS: MedidasLi = { peso: 0.2, altura: 10, largura: 12, profundidade: 14 };
const FICHA: FichaAnuncioLi = {
  categorias: [1],
  marca: 1,
  destaque: false,
  usado: false,
  descricao: null,
};
const texto = (html: string): DescricaoCompostaLi => ({
  tipo: 'texto',
  html,
  base: 'erp',
  tabela: 'sem-tabela',
});

/** The ERP that wants exactly what {@link paiNaLojaLi} holds. */
function erpDoPai(over: Partial<ErpDoPaiLi> = {}, ficha: Partial<FichaAnuncioLi> = {}): ErpDoPaiLi {
  const f = { ...FICHA, ...ficha };
  return {
    nome: 'Produto 500',
    medidas: MEDIDAS,
    marcaId: f.marca,
    ficha: f,
    descricao: texto('<p>texto</p>'),
    ...over,
  };
}

function corpoDoPai(loja: DocData = {}, erp: ErpDoPaiLi = erpDoPai(), sem: string[] = []) {
  const r = edicaoErpDoPaiLi(lido(paiNaLojaLi(loja), sem), ID_PAI_ANUNCIO_LI, erp);
  if (r.kind !== 'corpo') throw new TypeError(`sem corpo: ${r.campo}`);
  return r;
}

/** The fields the body changes over the store. */
function mudados(loja: DocData, erp: ErpDoPaiLi) {
  const r = corpoDoPai(loja, erp);
  return camposDiferentesLi(
    valoresDoCorpoLi(r.produto),
    valoresDoProdutoLi(lido(paiNaLojaLi(loja))),
  );
}

describe('the main product', () => {
  it('an ERP that wants what the store holds ⇒ the store’s own body, nothing changed, no note', () => {
    const r = corpoDoPai();
    expect(r.produto).toEqual(edicaoDoPaiLi());
    expect(r.descricao).toBe('<p>texto</p>');
    expect(r.notas).toEqual({
      vazioNoErp: [],
      nomeCortado: false,
      tabelaNaoEncontrada: false,
      opcoesDiferentes: false,
    });
    expect(mudados({}, erpDoPai())).toEqual([]);
  });

  it.each([
    ['the name', erpDoPai({ nome: 'Produto novo' }), ['nome']],
    ['the weight', erpDoPai({ medidas: { ...MEDIDAS, peso: 0.5 } }), ['peso']],
    ['the height', erpDoPai({ medidas: { ...MEDIDAS, altura: 11 } }), ['altura']],
    ['the width', erpDoPai({ medidas: { ...MEDIDAS, largura: 13 } }), ['largura']],
    ['the depth', erpDoPai({ medidas: { ...MEDIDAS, profundidade: 15 } }), ['profundidade']],
    ['the brand', erpDoPai({}, { marca: 2 }), ['marca']],
    ['the categories', erpDoPai({}, { categorias: [1, 3] }), ['categorias']],
    ['the highlight flag', erpDoPai({}, { destaque: true }), ['destaque']],
    ['the used flag', erpDoPai({}, { usado: true }), ['usado']],
    ['the description', erpDoPai({ descricao: texto('<p>novo</p>') }), ['descricao']],
  ])(
    '%s the ERP changed ⇒ exactly that field changes, every other one is echoed',
    (_c, erp, campos) => {
      expect(mudados({}, erp)).toEqual(campos);
    },
  );

  it('⚠️ NEAR-MISS: the categories in another order are another path, and change', () => {
    expect(
      mudados(
        { categorias: ['/api/v1/categoria/1', '/api/v1/categoria/3'] },
        erpDoPai({}, { categorias: [3, 1] }),
      ),
    ).toEqual([]);
    expect(corpoDoPai({}, erpDoPai({}, { categorias: [3, 1] })).produto.categoriaIds).toEqual([
      3, 1,
    ]);
  });

  it.each([
    ['a blank name', erpDoPai({ nome: '  ' }), 'nome', 'Produto 500'],
    ['no weight', erpDoPai({ medidas: { ...MEDIDAS, peso: null } }), 'peso', 0.2],
    ['no height', erpDoPai({ medidas: { ...MEDIDAS, altura: null } }), 'altura', 10],
    ['no brand', erpDoPai({}, { marca: null }), 'marca', 1],
    ['no categories', erpDoPai({}, { categorias: null }), 'categorias', [1]],
    ['no description', erpDoPai({ descricao: { tipo: 'sem-texto' } }), 'descricao', '<p>texto</p>'],
  ])(
    '%s in the ERP ⇒ the store’s value stays, and the field is listed',
    (_c, erp, campo, valor) => {
      const r = corpoDoPai({}, erp);
      const chave = {
        nome: 'nome',
        peso: 'peso',
        altura: 'altura',
        marca: 'marcaId',
        categorias: 'categoriaIds',
        descricao: 'descricaoCompleta',
      }[campo] as keyof typeof r.produto;
      expect(r.produto[chave]).toEqual(valor);
      expect(r.notas.vazioNoErp).toEqual([campo]);
      expect(mudados({}, erp)).toEqual([]);
    },
  );

  it('⚠️ NEAR-MISS: a field empty on both sides is no news', () => {
    const erp = erpDoPai({ descricao: { tipo: 'sem-texto' } }, { marca: null });
    const r = corpoDoPai({ marca: null, descricao_completa: null }, erp);
    expect(r.notas.vazioNoErp).toEqual([]);
    expect(r.produto).toMatchObject({ marcaId: null, descricaoCompleta: null });
    expect(r.descricao).toBeNull();
  });

  it('every empty ERP field at once ⇒ listed in the fields’ order', () => {
    const erp = erpDoPai(
      { nome: '', medidas: { peso: null, altura: null, largura: null, profundidade: null } },
      { marca: null, categorias: null, destaque: null, usado: null },
    );
    expect(corpoDoPai({}, { ...erp, descricao: { tipo: 'sem-texto' } }).notas.vazioNoErp).toEqual([
      'nome',
      'descricao',
      'peso',
      'altura',
      'largura',
      'profundidade',
      'categorias',
      'marca',
      'destaque',
      'usado',
    ]);
  });

  it('a size chart that cannot be read ⇒ the store’s description, its own note, never “empty”', () => {
    const r = corpoDoPai({}, erpDoPai({ descricao: { tipo: 'tabela-nao-encontrada' } }));
    expect(r.produto.descricaoCompleta).toBe('<p>texto</p>');
    expect(r.descricao).toBeNull();
    expect(r.notas).toMatchObject({ tabelaNaoEncontrada: true, vazioNoErp: [] });
  });

  describe('the highlight and used flags', () => {
    const casos: [boolean | null, boolean | null, boolean, boolean][] = [
      [true, false, true, false],
      [false, true, false, false],
      [true, null, true, false],
      [null, true, true, true],
      [null, false, false, true],
      [null, null, false, false],
    ];
    it.each(casos)('card %s, store %s ⇒ %s (listed: %s)', (ficha, loja, sai, listado) => {
      const r = corpoDoPai(
        { destaque: loja, usado: loja },
        erpDoPai({}, { destaque: ficha, usado: ficha }),
      );
      expect(r.produto).toMatchObject({ destaque: sai, usado: sai });
      expect(r.notas.vazioNoErp).toEqual(listado ? ['destaque', 'usado'] : []);
    });
  });

  describe('the name a cut ERP name leaves', () => {
    const longo = 'N'.repeat(100);
    it.each([
      ['exactly the limit, the store’s longer and starting with it', longo, `${longo} Azul`, true],
      [
        '⚠️ NEAR-MISS: one character under the limit',
        longo.slice(1),
        `${longo.slice(1)} Azul`,
        false,
      ],
      ['⚠️ NEAR-MISS: the store’s the same length', longo, `${'N'.repeat(99)}M`, false],
      ['⚠️ NEAR-MISS: the store’s longer, not starting with it', longo, `M${longo}`, false],
    ])('%s ⇒ the store’s name stays: %s', (_c, erpNome, lojaNome, fica) => {
      const r = edicaoErpDoPaiLi(
        lido(paiNaLojaLi({ nome: lojaNome })),
        ID_PAI_ANUNCIO_LI,
        erpDoPai({ nome: erpNome }),
      );
      if (fica) {
        expect(r).toMatchObject({ notas: { nomeCortado: true } });
        if (r.kind === 'corpo') expect(r.produto.nome).toBe(lojaNome);
      } else {
        expect(r).toMatchObject({
          kind: 'corpo',
          produto: { nome: erpNome },
          notas: { nomeCortado: false },
        });
      }
    });
  });

  it('`ativo` is the store’s: a paused product stays paused; ⚠️ one the read does not say ⇒ sem-copia', () => {
    expect(corpoDoPai({ ativo: false }).produto.ativo).toBe(false);
    expect(corpoDoPai({ ativo: true }).produto.ativo).toBe(true);
    const r = edicaoErpDoPaiLi(lido(paiNaLojaLi({ ativo: 'sim' })), ID_PAI_ANUNCIO_LI, erpDoPai());
    expect(r).toEqual({ kind: 'sem-copia', campo: 'ativo' });
  });

  it.each([
    ['the slug absent', {}, ['apelido'], 'apelido'],
    ['the SKU not a text', { sku: 7 }, [], 'sku'],
    ['the grades unreadable', { grades: 'x' }, [], 'grades'],
    ['a code an object', { mpn: {} }, [], 'mpn'],
  ])('%s ⇒ sem-copia, nothing guessed', (_c, over, sem, campo) => {
    const r = edicaoErpDoPaiLi(lido(paiNaLojaLi(over), sem), ID_PAI_ANUNCIO_LI, erpDoPai());
    expect(r).toEqual({ kind: 'sem-copia', campo });
  });

  it('⚠️ NEAR-MISS: the slug `null` is a value, and is echoed', () => {
    expect(corpoDoPai({ apelido: null }).produto.apelido).toBeNull();
  });

  it('the video is echoed and the photos are never in the body', () => {
    const r = corpoDoPai({
      url_video_youtube: 'https://video.invalid/v',
      imagens: [{ id: 77, caminho: 'x.jpg', posicao: 0, principal: true }],
    });
    expect(r.produto.urlVideoYoutube).toBe('https://video.invalid/v');
    expect(Object.keys(montarProdutoAlteradoLi(r.produto))).not.toContain('imagens');
  });

  it('the GTIN is echoed', () => {
    const r = corpoDoPai({ gtin: '7890000000017' }, erpDoPai({ nome: 'Produto novo' }));
    expect(r.produto.gtin).toBe('7890000000017');
  });

  it('a store value the package refuses to send back (a fractional height the ERP leaves empty) ⇒ sem-copia `corpo`, never a throw', () => {
    const r = edicaoErpDoPaiLi(
      lido(paiNaLojaLi({ altura: '10.5' })),
      ID_PAI_ANUNCIO_LI,
      erpDoPai({ medidas: { ...MEDIDAS, altura: null } }),
    );
    expect(r).toEqual({ kind: 'sem-copia', campo: 'corpo' });
  });

  it('a store id other than the one asked ⇒ sem-copia', () => {
    const r = edicaoErpDoPaiLi(lido(paiNaLojaLi()), ID_PAI_ANUNCIO_LI + 1, erpDoPai());
    expect(r).toEqual({ kind: 'sem-copia', campo: 'id' });
  });
});

describe('the measures, as the comparison reads them', () => {
  it.each([
    [{ pesoBrutoKg: 0.5, alturaCm: 10, larguraCm: 12, profundidadeCm: 14 }],
    [{ pesoBrutoKg: 0.1234, alturaCm: 10.2, larguraCm: 0.4, profundidadeCm: 99.99 }],
    [{ pesoBrutoKg: 12.3456, alturaCm: 1, larguraCm: 1, profundidadeCm: 1 }],
  ])('the body says exactly what the ERP wants: %j', (dados) => {
    const medidas = medidasDoMembroLi(dados, null);
    const r = corpoDoPai({}, erpDoPai({ medidas }));
    const corpo = valoresDoCorpoLi(r.produto);
    const erp = valoresDoErpLi({ nome: 'x', medidas, marcaId: null });
    for (const campo of ['peso', 'altura', 'largura', 'profundidade'] as const) {
      expect(corpo[campo]).toBe(erp[campo]);
    }
  });

  it('⚠️ NEAR-MISS: 0.5 kg and 0.51 kg stay apart; 0.5 and 0.500 do not', () => {
    const peso = (kg: number) =>
      valoresDoErpLi({ nome: 'x', medidas: { ...MEDIDAS, peso: kg }, marcaId: null }).peso;
    expect(peso(0.5)).not.toBe(peso(0.51));
    expect(mudados({ peso: '0.500' }, erpDoPai({ medidas: { ...MEDIDAS, peso: 0.5 } }))).toEqual(
      [],
    );
  });
});

describe('a variation', () => {
  const OPCOES = [{ gradeId: GRADE_ANUNCIO_LI, opcaoId: ID_FILHO_ANUNCIO_LI }];
  const erpDoFilho = (over: Partial<ErpDoFilhoLi> = {}): ErpDoFilhoLi => ({
    nome: 'Produto 501',
    medidas: MEDIDAS,
    marcaId: 1,
    opcoes: OPCOES,
    ...over,
  });
  const corpoDoFilho = (loja: DocData = {}, erp: ErpDoFilhoLi = erpDoFilho()) => {
    const r = edicaoErpDoFilhoLi(lido(filhoNaLojaLi(loja)), ID_FILHO_ANUNCIO_LI, erp);
    if (r.kind !== 'corpo') throw new TypeError(`sem corpo: ${r.campo}`);
    return r;
  };

  it('an ERP that wants what the store holds ⇒ the store’s own body, no category list', () => {
    const r = corpoDoFilho();
    expect(r.produto).toEqual(edicaoDoFilhoLi());
    expect(r.descricao).toBeNull();
    expect(montarProdutoAlteradoLi(r.produto).categorias).toBeNull();
    expect(r.notas.opcoesDiferentes).toBe(false);
  });

  it('its name, measures and the card’s brand are the ERP’s', () => {
    const r = corpoDoFilho(
      {},
      erpDoFilho({ nome: 'Produto novo', marcaId: 2, medidas: { ...MEDIDAS, altura: 20 } }),
    );
    expect(r.produto).toMatchObject({ nome: 'Produto novo', marcaId: 2, altura: 20 });
  });

  it('⚠️ NEAR-MISS: no brand on the card ⇒ the store’s stays, listed', () => {
    const r = corpoDoFilho({}, erpDoFilho({ marcaId: null }));
    expect(r.produto.marcaId).toBe(1);
    expect(r.notas.vazioNoErp).toEqual(['marca']);
  });

  it('its description is the store’s, carried when it has one and left out when it has none', () => {
    expect(corpoDoFilho({ descricao_completa: '<p>filho</p>' }).produto.descricaoCompleta).toBe(
      '<p>filho</p>',
    );
    expect(Object.keys(corpoDoFilho({ descricao_completa: null }).produto)).not.toContain(
      'descricaoCompleta',
    );
  });

  it('other options in the ERP ⇒ the store’s are kept, with a note; the order does not count', () => {
    const outras = [{ gradeId: GRADE_ANUNCIO_LI, opcaoId: 9 }];
    expect(corpoDoFilho({}, erpDoFilho({ opcoes: outras })).notas.opcoesDiferentes).toBe(true);
    expect(corpoDoFilho({}, erpDoFilho({ opcoes: null })).notas.opcoesDiferentes).toBe(true);
    const r = corpoDoFilho({}, erpDoFilho({ opcoes: outras }));
    expect(r.produto.opcoes).toEqual(OPCOES);
    const duas = [
      { gradeId: GRADE_ANUNCIO_LI + 1, opcaoId: 3 },
      { gradeId: GRADE_ANUNCIO_LI, opcaoId: ID_FILHO_ANUNCIO_LI },
    ];
    const loja = {
      variacoes: ['/api/v1/grade/8946/variacao/501', '/api/v1/grade/8947/variacao/3'],
    };
    expect(corpoDoFilho(loja, erpDoFilho({ opcoes: duas })).notas.opcoesDiferentes).toBe(false);
  });

  it('⚠️ NEAR-MISS: a variation whose parent or options do not read ⇒ sem-copia', () => {
    const semPai = edicaoErpDoFilhoLi(
      lido(filhoNaLojaLi({ pai: 'x' })),
      ID_FILHO_ANUNCIO_LI,
      erpDoFilho(),
    );
    expect(semPai).toEqual({ kind: 'sem-copia', campo: 'pai' });
    const semOpcoes = edicaoErpDoFilhoLi(
      lido(filhoNaLojaLi({ variacoes: [] })),
      ID_FILHO_ANUNCIO_LI,
      erpDoFilho(),
    );
    expect(semOpcoes).toEqual({ kind: 'sem-copia', campo: 'variacoes' });
  });

  it('one whose `ativo` does not read ⇒ sem-copia `ativo`', () => {
    const r = edicaoErpDoFilhoLi(
      lido(filhoNaLojaLi({ ativo: 'sim' })),
      ID_FILHO_ANUNCIO_LI,
      erpDoFilho(),
    );
    expect(r).toEqual({ kind: 'sem-copia', campo: 'ativo' });
  });

  it('a hidden variation stays hidden', () => {
    expect(corpoDoFilho({ ativo: false }).produto.ativo).toBe(false);
  });
});
