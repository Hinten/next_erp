/**
 * `desvincularAnuncio.ts` (master plan step 11): which link documents an unlink deletes and in which
 * order, the card it keeps, what refuses it, and who may write at the same time. Over the fake
 * Firestore; the last case publishes the family again through the Enviar rig. Every value is
 * invented; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CAMPO_PRODUTO_LI,
  CODIGO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  type FichaAnuncioLi,
  MAX_DESCRICAO_FICHA_LI,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import {
  SITUACAO_DO_VINCULO_NO_PRODUTO_LI,
  escanearVinculosDoProdutoLi,
} from '../importacao/resolucao';
import { type DocData, FakeDb, asDb, grpc } from '../testing/fakeDb';
import { AGORA_MS, caminhoAviso, seedConta } from '../testing/fixtures';
import { ID_FILHO_ANUNCIO_LI, ID_PAI_ANUNCIO_LI } from '../testing/lojaAnuncioLi';
import { seedLinkFilho, seedProduto } from '../testing/reconcileEstoqueLi';
import {
  CONTA_ENVIAR_LI,
  FICHA_ENVIAR_LI,
  FILHO_2_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  PRECO_DA_RAIZ_ENVIAR_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  fotosPostadasLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { levantarAvisosDoAnuncioLi } from '../testing/rigStatusLi';
import { chaveDoAvisoAnuncioLi, chaveDoAvisoStatusAnuncioLi } from './avisosAnuncio';
import { lerCartaoAnuncioLi } from './cartaoAnuncio';
import {
  CONCORRENCIA_DESVINCULAR_LI,
  type EntradaDesvincularLi,
  desvincularAnuncioLi,
} from './desvincularAnuncio';
import { MAX_TENTATIVAS_INICIO_LI, PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS } from './estadoAnuncio';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('desvincularAnuncio.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const CONTA = CONTA_ENVIAR_LI;
const RAIZ = RAIZ_ENVIAR_LI;
const FILHO_A = FILHO_ENVIAR_LI;
const FILHO_B = FILHO_2_ENVIAR_LI;
const E = ESTADO_ANUNCIO_LI;
const DOC = `anunciosLojaIntegrada/${CONTA}:${RAIZ}`;
const AVISO = caminhoAviso(chaveDoAvisoAnuncioLi(CONTA, RAIZ));
const AVISO_STATUS = caminhoAviso(chaveDoAvisoStatusAnuncioLi(CONTA, RAIZ));
const FICHA_GUARDADA: FichaAnuncioLi = { ...FICHA_ENVIAR_LI, descricao: 'minha' };

const linksDe = (produtoId: string) => `produtos/${produtoId}/produtolojaintegrada`;
const link = (produtoId: string, docId: string) => `${linksDe(produtoId)}/${docId}`;
const apagados = (db: FakeDb) =>
  db.escritas.filter((w) => w.verbo === 'delete').map((w) => w.caminho);

/** A family linked to this conta: the main product (500), two variations (501, 502). */
function familia(raiz: DocData = {}): FakeDb {
  const db = new FakeDb();
  seedConta(db, CONTA);
  seedProduto(db, RAIZ, { paiId: null, ...raiz });
  seedProduto(db, FILHO_A, { paiId: RAIZ, ordem: 1 });
  seedProduto(db, FILHO_B, { paiId: RAIZ, ordem: 2 });
  seedLinkFilho(db, RAIZ, '500', CONTA, 500, { paiProdutoIntegradaId: null });
  seedLinkFilho(db, FILHO_A, '501', CONTA, 501, { paiProdutoIntegradaId: 500 });
  seedLinkFilho(db, FILHO_B, '502', CONTA, 502, { paiProdutoIntegradaId: 500 });
  return db;
}

/** Another writer deletes a link. */
const apagarPorFora = (db: FakeDb, produtoId: string, docId: string) =>
  produtoLojaIntegradaLinkCollection.docRef(asDb(db), { produtoId }, docId).delete();

/** Over a stored document, as another writer would. */
const mexer = (db: FakeDb, caminho: string, over: DocData) => {
  db.seed(caminho, { ...db.ler(caminho), ...over });
};

/** The family's listing document, a finished Enviar unless said otherwise. */
function guardar(db: FakeDb, over: DocData = {}): void {
  db.seed(DOC, {
    contaId: CONTA,
    produtoId: RAIZ,
    acao: ACAO_ANUNCIO_LI.enviar,
    estado: E.concluido,
    execucao: 'exec-1',
    seq: 4,
    atualizadoEm: AGORA_MS - 1,
    ...over,
  });
}

/** Both alerts of the family, raised at `agoraMs`. */
const avisar = (db: FakeDb, agoraMs = AGORA_MS - 1) =>
  levantarAvisosDoAnuncioLi(db, { contaId: CONTA, produtoId: RAIZ, agoraMs });

const abertos = (db: FakeDb) =>
  [AVISO, AVISO_STATUS].map((c) => {
    const row = db.ler(c);
    return row !== undefined && row.resolvidoEm == null;
  });

const desvincular = (
  db: FakeDb,
  alvo: EntradaDesvincularLi['alvo'] = 'familia',
  agoraMs: () => number = () => AGORA_MS,
  produtoId = RAIZ,
) =>
  desvincularAnuncioLi(asDb(db), { contaId: CONTA, loja: 'Loja 1', produtoId, alvo }, { agoraMs });

/** The whole answer of an unlink that ended, `over` over nothing kept, saved or closed. */
const desvinculado = (n: number, over: DocData = {}) => ({
  kind: 'desvinculado',
  apagados: n,
  mantidos: 0,
  fichaSalva: false,
  textosPerdidos: 0,
  avisosFechados: 0,
  ...over,
});

const livre = (db: FakeDb, produtoId: string, liId: number) =>
  escanearVinculosDoProdutoLi({ db: asDb(db), contaId: CONTA }, produtoId, liId);

describe('the whole family', () => {
  it('every document of this conta gone, its drafts too, the variations’ before the main product’s; another conta’s stay', async () => {
    const db = familia();
    seedLinkFilho(db, FILHO_A, 'rascunho', CONTA, 0, { id: null });
    seedLinkFilho(db, FILHO_A, 'lixeira', CONTA, 501, { removido: true });
    seedLinkFilho(db, FILHO_B, 'texto', CONTA, '502');
    seedLinkFilho(db, FILHO_B, 'sem-conta', CONTA, 502, { contaLojaIntegrada: 7 });
    seedLinkFilho(db, RAIZ, 'rascunho', CONTA, 0, { id: null });
    const ficam = [
      link(RAIZ, 'outra'),
      link(FILHO_A, 'outra'),
      link(FILHO_A, 'outra-r'),
      link(FILHO_B, 'nada'),
    ];
    seedLinkFilho(db, RAIZ, 'outra', 'conta-2', 900);
    seedLinkFilho(db, FILHO_A, 'outra', 'conta-2', 901);
    seedLinkFilho(db, FILHO_A, 'outra-r', 'conta-2', 0, { id: null });
    seedLinkFilho(db, FILHO_B, 'nada', CONTA, 0, { contaLojaIntegrada: 7, id: null });
    const antes = ficam.map((c) => db.ler(c));

    expect(await desvincular(db)).toEqual(desvinculado(8, { fichaSalva: true }));

    const ordem = apagados(db);
    expect([...ordem].sort()).toEqual(
      [
        link(FILHO_A, '501'),
        link(FILHO_A, 'rascunho'),
        link(FILHO_A, 'lixeira'),
        link(FILHO_B, '502'),
        link(FILHO_B, 'texto'),
        link(FILHO_B, 'sem-conta'),
        link(RAIZ, '500'),
        link(RAIZ, 'rascunho'),
      ].sort(),
    );
    expect(ordem.slice(-2).every((c) => c.startsWith(linksDe(RAIZ)))).toBe(true);
    expect(ficam.map((c) => db.ler(c))).toEqual(antes);
    // Nothing left behind makes the import refuse to link them again.
    for (const [produtoId, liId] of [
      [RAIZ, 500],
      [FILHO_A, 501],
      [FILHO_B, 502],
    ] as const) {
      expect((await livre(db, produtoId, liId)).situacao).toBe(
        SITUACAO_DO_VINCULO_NO_PRODUTO_LI.livre,
      );
    }
  });

  it('60 variations, one inactive ⇒ every one unlinked, a few read and deleted at a time, the main product last', async () => {
    const db = familia();
    const emVoo = { leitura: 0, delete: 0 };
    const pico = { leitura: 0, delete: 0 };
    const durante = (o: keyof typeof pico) => async () => {
      emVoo[o] += 1;
      pico[o] = Math.max(pico[o], emVoo[o]);
      await new Promise((r) => setTimeout(r, 1));
      emVoo[o] -= 1;
    };
    for (let i = 3; i <= 60; i += 1) {
      const id = `prod-extra-${String(i)}`;
      seedProduto(db, id, { paiId: RAIZ, ordem: i, ativo: i !== 3 });
      seedLinkFilho(db, id, String(500 + i), CONTA, 500 + i);
      db.antesDaProximaConsulta(linksDe(id), durante('leitura'));
      db.antesDaProximaEscrita(link(id, String(500 + i)), durante('delete'));
    }
    expect(await desvincular(db)).toMatchObject({ kind: 'desvinculado', apagados: 61 });
    expect(apagados(db).at(-1)).toBe(link(RAIZ, '500'));
    for (const n of Object.values(pico)) {
      expect(n).toBeGreaterThan(1);
      expect(n).toBeLessThanOrEqual(CONCORRENCIA_DESVINCULAR_LI);
    }
    expect(db.consultas.filter((c) => c.limite !== null)).toEqual([]);
  });

  it('a produto with no variations ⇒ its own links go', async () => {
    const db = new FakeDb();
    seedProduto(db, RAIZ, { paiId: null });
    seedLinkFilho(db, RAIZ, '500', CONTA, 500, { paiProdutoIntegradaId: null });
    expect(await desvincular(db)).toEqual(desvinculado(1, { fichaSalva: true }));
  });

  it('both alerts closed; NEAR-MISS: another conta’s listing document and links are never read', async () => {
    const db = familia();
    await avisar(db);
    expect(await desvincular(db)).toEqual(desvinculado(3, { fichaSalva: true, avisosFechados: 2 }));
    expect(abertos(db)).toEqual([false, false]);
    expect(db.leituras.filter((c) => c.startsWith('anunciosLojaIntegrada/'))).toEqual([DOC]);
  });

  it('nothing to delete ⇒ no card, the alerts still closed; a second time, not one write', async () => {
    const db = familia();
    await avisar(db);
    db.falharEscrita(AVISO, grpc(14, 'UNAVAILABLE'));
    await expect(desvincular(db)).rejects.toMatchObject({ code: 14 });
    db.falharEscrita(AVISO, null);
    db.seed(DOC, { ...db.ler(DOC), ficha: null });
    expect(await desvincular(db)).toEqual(desvinculado(0, { avisosFechados: 2 }));
    expect(db.ler(DOC)?.ficha).toBeNull();
    const n = db.escritas.length;
    expect(await desvincular(db)).toEqual(desvinculado(0));
    expect(db.escritas).toHaveLength(n);
  });
});

describe('the card a whole unlink keeps', () => {
  const TEXTO = { descricao_html: '<p>minha</p>', destaque: true, marca: '/api/v1/marca/7' };
  /** The card the listing card's read answers now. */
  const noCartao = async (db: FakeDb) => {
    const r = await lerCartaoAnuncioLi(
      asDb(db),
      { contaId: CONTA, produtoId: RAIZ },
      { agoraMs: () => AGORA_MS, ambiente: {} },
    );
    if (r.kind !== 'cartao') throw new Error(`o cartão respondeu ${r.kind}`);
    return r.resposta.ficha;
  };

  it('none stored ⇒ the one the card’s read answered, saved with no stamp BEFORE the first delete, in a document that never ran', async () => {
    const db = familia({ ehUsado: true });
    mexer(db, link(RAIZ, '500'), TEXTO);
    const ficha = await noCartao(db);
    expect(ficha).toEqual({
      categorias: null,
      marca: 7,
      destaque: true,
      usado: null,
      descricao: '<p>minha</p>',
    });
    expect(await desvincular(db)).toMatchObject({ fichaSalva: true });
    expect(db.escritas[0]).toMatchObject({ verbo: 'create', caminho: DOC });
    expect(db.ler(DOC)).toMatchObject({ estado: E.rascunho, execucao: null, ficha, fichaEm: null });
    // What the card's read answers after it is the same card.
    expect(await noCartao(db)).toEqual(ficha);
  });

  it('only drafts ⇒ deleted, what they hold in the card, `usado` the produto’s', async () => {
    const db = familia({ ehUsado: true });
    mexer(db, link(RAIZ, '500'), { ...TEXTO, id: null });
    const ficha = await noCartao(db);
    expect(ficha).toMatchObject({ descricao: '<p>minha</p>', usado: true });
    expect(await desvincular(db)).toEqual(desvinculado(3, { fichaSalva: true }));
    expect(db.ler(DOC)).toMatchObject({ ficha, fichaEm: null });
  });

  it.each([
    [false, false],
    ['sim', null],
  ])(
    'only drafts, the produto’s `ehUsado` %j ⇒ `usado` %j, the one the card’s read answered',
    async (ehUsado, usado) => {
      const db = familia({ ehUsado });
      mexer(db, link(RAIZ, '500'), { id: null });
      const ficha = await noCartao(db);
      expect(ficha?.usado).toBe(usado);
      await desvincular(db);
      expect(db.ler(DOC)?.ficha).toEqual(ficha);
    },
  );

  it('⚠️ a text held only by a link whose conta does not read ⇒ kept', async () => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), { ...TEXTO, contaLojaIntegrada: 7 });
    expect(await noCartao(db)).toMatchObject({ descricao: null });
    await desvincular(db);
    expect(db.ler(DOC)?.ficha).toMatchObject({ descricao: '<p>minha</p>', marca: 7 });
  });

  it('NEAR-MISS: beside a draft of this conta ⇒ the draft’s, the one the card’s read answered', async () => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), { ...TEXTO, contaLojaIntegrada: 7 });
    const nosso = { id: null, descricao_html: '<p>rascunho</p>' };
    seedLinkFilho(db, RAIZ, 'rascunho', CONTA, 0, nosso);
    const ficha = await noCartao(db);
    await desvincular(db);
    expect(db.ler(DOC)?.ficha).toEqual(ficha);
    expect(ficha).toMatchObject({ descricao: '<p>rascunho</p>', marca: null });
  });

  it('NEAR-MISS: another conta’s text is never this one’s', async () => {
    const db = familia();
    seedLinkFilho(db, RAIZ, 'outra', 'conta-2', 900, TEXTO);
    await desvincular(db);
    expect(db.ler(DOC)?.ficha).toMatchObject({ descricao: null, marca: null });
  });

  it('a stored card stays as it is, its stamp too: the document is not written', async () => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), TEXTO);
    guardar(db, { ficha: FICHA_GUARDADA, fichaEm: AGORA_MS - 9 });
    const antes = db.ler(DOC);
    expect(await desvincular(db)).toEqual(desvinculado(3));
    expect(db.ler(DOC)).toEqual(antes);
    expect(db.escritasEm(DOC)).toEqual([]);
  });

  it('NEAR-MISS: a stored card beside a field that does not read ⇒ stays too', async () => {
    const db = familia();
    guardar(db, { ficha: FICHA_GUARDADA, fichaEm: AGORA_MS - 9, pausas: 'x' });
    const antes = db.ler(DOC);
    expect(await desvincular(db)).toEqual(desvinculado(3));
    expect(db.ler(DOC)).toEqual(antes);
  });

  it('a stored card that does not read ⇒ replaced', async () => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), TEXTO);
    guardar(db, { ficha: 'nao-e-uma-ficha', fichaEm: AGORA_MS - 9 });
    expect(await desvincular(db)).toMatchObject({ fichaSalva: true });
    expect(db.ler(DOC)).toMatchObject({
      ficha: { descricao: '<p>minha</p>' },
      fichaEm: null,
      estado: E.concluido,
      execucao: 'exec-1',
    });
  });

  it('⚠️ a card that cannot be saved ⇒ its error, nothing deleted', async () => {
    const db = familia();
    const falha = grpc(14, 'UNAVAILABLE');
    db.falharEscrita(DOC, falha);
    await expect(desvincular(db)).rejects.toBe(falha);
    expect(apagados(db)).toEqual([]);
  });

  it('NEAR-MISS: a main product with no link of its own ⇒ nothing to keep, no card', async () => {
    const db = familia();
    await apagarPorFora(db, RAIZ, '500');
    expect(await desvincular(db)).toEqual(desvinculado(2));
    expect(db.ler(DOC)).toBeUndefined();
  });
});

describe('the text of a whole unlink’s card, when the listing card shows none', () => {
  const LONGO = 'x'.repeat(MAX_DESCRICAO_FICHA_LI + 1);
  const VAZIA: FichaAnuncioLi = {
    categorias: null,
    marca: null,
    destaque: null,
    usado: null,
    descricao: null,
  };
  /** One more link of the main product; the documents are read in the order of their ids. */
  const maisUm = (db: FakeDb, docId: string, over: DocData, conta = CONTA) =>
    seedLinkFilho(db, RAIZ, docId, conta, 600, { paiProdutoIntegradaId: null, ...over });
  const texto = (descricao_html: unknown): DocData => ({ descricao_html });

  it.each<[string, DocData]>([
    ['a second store id', {}],
    ['one in the store’s trash', { removido: true }],
    ['a link whose conta does not read', { contaLojaIntegrada: 7 }],
    ['a draft', { id: null }],
  ])(
    '⚠️ only on %s ⇒ kept; that link’s categories, brand, highlight and used are not',
    async (_c, over) => {
      const db = familia({ ehUsado: true });
      maisUm(db, '600', {
        ...texto('<p>minha</p>'),
        categorias: ['/api/v1/categoria/3'],
        marca: '/api/v1/marca/7',
        destaque: true,
        usado: true,
        ...over,
      });
      expect(await desvincular(db)).toEqual(desvinculado(4, { fichaSalva: true }));
      expect(db.ler(DOC)).toMatchObject({
        ficha: { ...VAZIA, descricao: '<p>minha</p>' },
        fichaEm: null,
      });
    },
  );

  it('the fields of its own source stay beside the text of another link', async () => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), { destaque: false, marca: '/api/v1/marca/5' });
    maisUm(db, '600', { ...texto('<p>minha</p>'), destaque: true, marca: '/api/v1/marca/7' });
    await desvincular(db);
    expect(db.ler(DOC)?.ficha).toEqual({
      ...VAZIA,
      marca: 5,
      destaque: false,
      descricao: '<p>minha</p>',
    });
  });

  it('NEAR-MISS: the source has a text ⇒ that one, wherever its link comes; each other text counted', async () => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), texto('<p>da fonte</p>'));
    maisUm(db, '100', { ...texto('<p>primeira</p>'), removido: true });
    maisUm(db, '600', { ...texto('<p>terceira</p>'), removido: true });
    expect(await desvincular(db)).toEqual(desvinculado(5, { fichaSalva: true, textosPerdidos: 2 }));
    expect(db.ler(DOC)?.ficha).toMatchObject({ descricao: '<p>da fonte</p>' });
  });

  it('a text one character over the limit ⇒ not kept, counted; NEAR-MISS: of the exact length ⇒ kept', async () => {
    for (const [html, descricao, textosPerdidos] of [
      [LONGO, null, 1],
      [LONGO.slice(1), LONGO.slice(1), 0],
    ] as const) {
      const db = familia();
      maisUm(db, '600', texto(html));
      expect(await desvincular(db)).toEqual(desvinculado(4, { fichaSalva: true, textosPerdidos }));
      expect(db.ler(DOC)?.ficha).toEqual({ ...VAZIA, descricao });
    }
  });

  it('the first that fits, in the links’ order: one too long is passed over, a later one is left out', async () => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), texto(LONGO));
    maisUm(db, '600', texto(''));
    maisUm(db, '700', texto('<p>cabe</p>'));
    maisUm(db, '800', texto('<p>depois</p>'));
    expect(await desvincular(db)).toEqual(desvinculado(6, { fichaSalva: true, textosPerdidos: 2 }));
    expect(db.ler(DOC)?.ficha).toMatchObject({ descricao: '<p>cabe</p>' });
  });

  it.each([
    ['blank on the source', '<p><br/></p>', '<p>minha</p>', '<p>minha</p>'],
    ['blank on the other', '<p>minha</p>', '<p>&nbsp;</p>', '<p>minha</p>'],
    ['blank on both ⇒ the source’s', ' ', '<p>&nbsp;</p>', ' '],
    ['NEAR-MISS: only an image is a text', '<img src="a"/>', ' ', '<img src="a"/>'],
  ])(
    'a text that shows nothing never stands for one, and is no loss — %s',
    async (_c, daFonte, daOutra, descricao) => {
      const db = familia();
      mexer(db, link(RAIZ, '500'), texto(daFonte));
      maisUm(db, '600', texto(daOutra));
      expect(await desvincular(db)).toMatchObject({ fichaSalva: true, textosPerdidos: 0 });
      expect(db.ler(DOC)?.ficha).toMatchObject({ descricao });
    },
  );

  it.each([
    ['EQUAL: the kept text on every link', ['<p>a</p>', '<p>a</p>', '<p>a</p>'], 0],
    ['NEAR-MISS: one space more', ['<p>a</p>', '<p>a</p> ', '<p>a</p>'], 1],
    ['one lost text on two links ⇒ once', ['<p>a</p>', '<p>b</p>', '<p>b</p>'], 1],
  ])('what is counted — %s', async (_c, [primeira, segunda, terceira], textosPerdidos) => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), texto(primeira));
    maisUm(db, '600', texto(segunda));
    maisUm(db, '700', texto(terceira));
    expect(await desvincular(db)).toMatchObject({ fichaSalva: true, textosPerdidos });
  });

  it.each([
    ['already stored', (db: FakeDb, guardarUma: () => void) => guardarUma()],
    [
      'another click saves first',
      (db: FakeDb, guardarUma: () => void) => db.antesDaProximaEscrita(DOC, guardarUma),
    ],
  ])('⚠️ a card %s ⇒ untouched; the texts nobody was shown are counted', async (_c, preparar) => {
    const db = familia();
    maisUm(db, '600', texto('<p>minha</p>'));
    maisUm(db, '700', texto(LONGO));
    const semTexto = { ...FICHA_GUARDADA, descricao: null };
    preparar(db, () => guardar(db, { ficha: semTexto, fichaEm: AGORA_MS - 9 }));
    expect(await desvincular(db)).toEqual(desvinculado(5, { textosPerdidos: 2 }));
    expect(db.ler(DOC)).toMatchObject({ ficha: semTexto, fichaEm: AGORA_MS - 9 });
  });

  it.each<[string, string, DocData, number]>([
    ['the one the listing card showed, replaced there', '<p>vista</p>', {}, 0],
    ['the stored card’s own, on another link', FICHA_GUARDADA.descricao ?? '', {}, 0],
    ['NEAR-MISS: neither', '<p>outra</p>', {}, 1],
    ['NEAR-MISS: on a link whose conta does not read', '<p>x</p>', { contaLojaIntegrada: 7 }, 1],
  ])('beside a stored card — %s', async (_c, daOutra, over, textosPerdidos) => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), texto('<p>vista</p>'));
    maisUm(db, '600', { ...texto(daOutra), ...over });
    guardar(db, { ficha: FICHA_GUARDADA, fichaEm: AGORA_MS - 9 });
    expect(await desvincular(db)).toEqual(desvinculado(4, { textosPerdidos }));
  });

  it('a stored card, every link’s conta unreadable ⇒ no listing card showed their text: counted', async () => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), { ...texto('<p>minha</p>'), contaLojaIntegrada: 7 });
    guardar(db, { ficha: FICHA_GUARDADA, fichaEm: AGORA_MS - 9 });
    expect(await desvincular(db)).toEqual(desvinculado(3, { textosPerdidos: 1 }));
  });

  it('⚠️ an unlink that stopped halfway ⇒ its next run counts what the first card left out', async () => {
    const db = familia();
    mexer(db, link(RAIZ, '500'), texto('<p>guardada</p>'));
    maisUm(db, '600', texto('<p>fora</p>'));
    const falha = grpc(14, 'UNAVAILABLE');
    db.falharEscrita(link(RAIZ, '500'), falha);
    await expect(desvincular(db)).rejects.toBe(falha);
    expect(db.ler(DOC)?.ficha).toMatchObject({ descricao: '<p>guardada</p>' });
    db.falharEscrita(link(RAIZ, '500'), null);
    expect(await desvincular(db)).toMatchObject({ fichaSalva: false, textosPerdidos: 1 });
  });

  it('⚠️ another conta’s texts, one that fits and one that does not ⇒ neither read nor counted', async () => {
    const db = familia();
    maisUm(db, '600', texto('<p>da outra</p>'), 'conta-2');
    maisUm(db, '700', texto(LONGO), 'conta-2');
    expect(await desvincular(db)).toEqual(desvinculado(3, { fichaSalva: true }));
    expect(db.ler(DOC)?.ficha).toEqual(VAZIA);
  });

  it('some variations only ⇒ no text of the main product’s kept or counted: its links stay', async () => {
    const db = familia();
    maisUm(db, '600', texto(LONGO));
    expect(await desvincular(db, [FILHO_A])).toEqual(desvinculado(1));
    expect(db.ler(DOC)).toBeUndefined();
  });
});

describe('some of its variations', () => {
  it('one ⇒ its links only: no card, no alert closed, the main product’s links not even read', async () => {
    const db = familia();
    await avisar(db);
    const nossas = db.escritas.length;
    expect(await desvincular(db, [FILHO_A])).toEqual(desvinculado(1));
    expect(db.escritas.slice(nossas).map((w) => [w.verbo, w.caminho])).toEqual([
      ['delete', link(FILHO_A, '501')],
    ]);
    expect(abertos(db)).toEqual([true, true]);
    expect(db.ler(DOC)).toBeUndefined();
    expect(db.consultas.map((c) => c.colecao)).not.toContain(linksDe(RAIZ));
  });

  it('every one of them named ⇒ still theirs only: the main product linked, no card, the alerts open', async () => {
    const db = familia();
    await avisar(db);
    expect(await desvincular(db, [FILHO_A, FILHO_B])).toEqual(desvinculado(2));
    expect(db.ler(link(RAIZ, '500'))).toBeDefined();
    expect(abertos(db)).toEqual([true, true]);
  });

  it('the same one twice ⇒ its link counted once', async () => {
    const db = familia();
    expect(await desvincular(db, [FILHO_A, FILHO_A])).toEqual(desvinculado(1));
  });

  it.each([
    ['the main product', [RAIZ]],
    ['the main product beside a variation', [FILHO_A, RAIZ]],
    ['a produto of another family', ['prod-outro']],
    ['a produto that does not exist', [FILHO_A, 'prod-nenhum']],
  ])('%s ⇒ `alvo-invalido`, nothing deleted', async (_c, alvo) => {
    const db = familia();
    seedProduto(db, 'prod-outro', { paiId: 'prod-pai-2' });
    seedLinkFilho(db, 'prod-outro', '700', CONTA, 700);
    expect(await desvincular(db, alvo)).toEqual({ kind: 'alvo-invalido' });
    expect(db.escritas).toEqual([]);
  });
});

describe('what refuses it', () => {
  it('no such produto, and a variation asked as the main product', async () => {
    const db = familia();
    expect(await desvincular(db, 'familia', undefined, 'prod-nenhum')).toEqual({
      kind: 'produto-ausente',
    });
    for (const alvo of ['familia' as const, [FILHO_B]]) {
      expect(await desvincular(db, alvo, undefined, FILHO_A)).toEqual({ kind: 'nao-e-raiz' });
    }
    expect(db.escritas).toEqual([]);
  });

  it('NEAR-MISS: a root that names itself its own father ⇒ unlinked, once', async () => {
    const db = familia({ paiId: RAIZ });
    expect(await desvincular(db)).toMatchObject({ kind: 'desvinculado', apagados: 3 });
    expect(await desvincular(db, [RAIZ])).toEqual({ kind: 'alvo-invalido' });
  });

  it.each([['familia' as const], [[FILHO_A]]])(
    'a running job ⇒ `em-andamento`, nothing written (%j)',
    async (alvo) => {
      const db = familia();
      await avisar(db);
      guardar(db, { estado: E.executando });
      const n = db.escritas.length;
      expect(await desvincular(db, alvo)).toEqual({ kind: 'em-andamento' });
      expect(db.escritas).toHaveLength(n);
      expect(abertos(db)).toEqual([true, true]);
    },
  );

  it('⚠️ a running Pausar, the family’s card already stored ⇒ `em-andamento` too', async () => {
    const db = familia();
    guardar(db, { acao: ACAO_ANUNCIO_LI.pausar, estado: E.executando, ficha: FICHA_GUARDADA });
    expect(await desvincular(db)).toEqual({ kind: 'em-andamento' });
    expect(db.escritas).toEqual([]);
  });

  it.each([
    ['a header that does not read', { estado: 7 }],
    ['the key of another produto', { produtoId: 'prod-outro' }],
  ])('%s ⇒ `documento-ilegivel`, nothing written', async (_c, over) => {
    const db = familia();
    guardar(db, over);
    for (const alvo of ['familia' as const, [FILHO_A]]) {
      expect(await desvincular(db, alvo)).toEqual({ kind: 'documento-ilegivel' });
    }
    expect(db.escritas).toEqual([]);
  });

  it.each([
    [
      'a job that stopped long ago',
      { estado: E.executando, atualizadoEm: AGORA_MS - PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS },
    ],
    ['a job that ended', {}],
    ['a field outside the header that does not read', { pausas: 'x' }],
  ])('NEAR-MISS: %s ⇒ unlinked, the job’s own fields as they were', async (_c, over) => {
    const db = familia();
    const fatos = {
      ocultos: { [FILHO_A]: 501 },
      intencao: { produtoId: FILHO_B, sku: 'SKU-A-2', execucao: 'exec-1', despacho: 'd-1', em: 1 },
      pausado: true,
    };
    guardar(db, { ...fatos, ...over });
    const antes = db.ler(DOC);
    expect(await desvincular(db)).toMatchObject({ kind: 'desvinculado', apagados: 3 });
    const { ficha, fichaEm, ...resto } = db.ler(DOC) ?? {};
    expect(resto).toEqual(antes);
    expect([typeof ficha, fichaEm]).toEqual(['object', null]);
  });
});

describe('who else writes meanwhile', () => {
  /** `fn` right before each of the next `n` writes of `caminho`. */
  const antesDas = (db: FakeDb, caminho: string, n: number, fn: (i: number) => void) => {
    for (let i = 0; i < n; i += 1) db.antesDaProximaEscrita(caminho, () => fn(i));
  };
  const LINK_A = link(FILHO_A, '501');

  it('the import refreshes a link ⇒ judged again, still ours: deleted', async () => {
    const db = familia();
    antesDas(db, LINK_A, 1, () => mexer(db, LINK_A, { ativo: false }));
    expect(await desvincular(db)).toEqual(desvinculado(3, { fichaSalva: true }));
    expect(db.ler(LINK_A)).toBeUndefined();
  });

  it('⚠️ a link re-pointed to another conta ⇒ kept, as it is now', async () => {
    const db = familia();
    const deOutra = { contaLojaIntegrada: 'documents/integracao/conta-2' };
    antesDas(db, LINK_A, 1, () => mexer(db, LINK_A, deOutra));
    expect(await desvincular(db)).toEqual(desvinculado(2, { mantidos: 1, fichaSalva: true }));
    expect(db.ler(LINK_A)).toMatchObject({ ...deOutra, id: 501 });
  });

  it('NEAR-MISS: a link whose conta stopped reading, its store id still there ⇒ deleted', async () => {
    const db = familia();
    antesDas(db, LINK_A, 1, () => mexer(db, LINK_A, { contaLojaIntegrada: 7 }));
    expect(await desvincular(db)).toEqual(desvinculado(3, { fichaSalva: true }));
  });

  it('the main product’s link re-pointed to another conta ⇒ kept and counted', async () => {
    const db = familia();
    const caminho = link(RAIZ, '500');
    antesDas(db, caminho, 1, () =>
      mexer(db, caminho, { contaLojaIntegrada: 'documents/integracao/conta-2' }),
    );
    expect(await desvincular(db)).toEqual(desvinculado(2, { mantidos: 1, fichaSalva: true }));
    expect(db.ler(caminho)).toBeDefined();
  });

  it.each([
    ['a refused precondition', null],
    ['NOT_FOUND', grpc(5, 'NOT_FOUND')],
  ])('a link someone else deleted, answered as %s ⇒ not counted, never an error', async (_c, e) => {
    const db = familia();
    db.antesDaProximaEscrita(LINK_A, async () => {
      await apagarPorFora(db, FILHO_A, '501');
      if (e !== null) throw e;
    });
    expect(await desvincular(db)).toMatchObject({ kind: 'desvinculado', apagados: 2, mantidos: 0 });
  });

  it('a variation’s link rewritten before every attempt ⇒ `em-conflito`, the main product still linked, the alerts open; the same unlink finishes', async () => {
    const db = familia();
    await avisar(db);
    antesDas(db, LINK_A, MAX_TENTATIVAS_INICIO_LI, (i) =>
      mexer(db, LINK_A, { ativo: i % 2 === 0 }),
    );
    expect(await desvincular(db)).toEqual({ kind: 'em-conflito', apagados: 1 });
    expect(db.ler(LINK_A)).toBeDefined();
    expect(db.ler(link(RAIZ, '500'))).toBeDefined();
    expect(abertos(db)).toEqual([true, true]);
    expect(await desvincular(db)).toEqual(desvinculado(2, { avisosFechados: 2 }));
  });

  it('⚠️ one link of a variation disputed, its next one deleted ⇒ still `em-conflito`: the main product stays linked', async () => {
    const db = familia();
    seedLinkFilho(db, FILHO_A, 'rascunho', CONTA, 0, { id: null });
    antesDas(db, LINK_A, MAX_TENTATIVAS_INICIO_LI, (i) =>
      mexer(db, LINK_A, { ativo: i % 2 === 0 }),
    );
    expect(await desvincular(db)).toEqual({ kind: 'em-conflito', apagados: 2 });
    expect(db.ler(link(FILHO_A, 'rascunho'))).toBeUndefined();
    expect(db.ler(link(RAIZ, '500'))).toBeDefined();
  });

  it('NEAR-MISS: rewritten before every attempt but the last ⇒ deleted', async () => {
    const db = familia();
    antesDas(db, LINK_A, MAX_TENTATIVAS_INICIO_LI - 1, (i) =>
      mexer(db, LINK_A, { ativo: i % 2 === 0 }),
    );
    expect(await desvincular(db)).toMatchObject({ kind: 'desvinculado', apagados: 3 });
  });

  it('the main product’s link rewritten before every attempt ⇒ `em-conflito`, the alerts open', async () => {
    const db = familia();
    await avisar(db);
    const caminho = link(RAIZ, '500');
    antesDas(db, caminho, MAX_TENTATIVAS_INICIO_LI, (i) =>
      mexer(db, caminho, { ativo: i % 2 === 0 }),
    );
    expect(await desvincular(db)).toEqual({ kind: 'em-conflito', apagados: 2 });
    expect(abertos(db)).toEqual([true, true]);
  });

  it('⚠️ a job started while the links were read, the card already stored ⇒ `em-andamento`, nothing deleted', async () => {
    const db = familia();
    guardar(db, { ficha: FICHA_GUARDADA });
    db.antesDaProximaConsulta(linksDe(RAIZ), () => mexer(db, DOC, { estado: E.executando }));
    expect(await desvincular(db)).toEqual({ kind: 'em-andamento' });
    expect(apagados(db)).toEqual([]);
  });

  it('a job started right before the card is saved ⇒ `em-andamento`, nothing deleted, the job’s card untouched', async () => {
    const db = familia();
    guardar(db);
    const inicio = { estado: E.executando, ficha: FICHA_GUARDADA, fichaEm: AGORA_MS };
    antesDas(db, DOC, 1, () => mexer(db, DOC, inicio));
    expect(await desvincular(db)).toEqual({ kind: 'em-andamento' });
    expect(db.ler(DOC)).toMatchObject(inicio);
    expect(apagados(db)).toEqual([]);
  });

  it('a card another click saved first ⇒ that one stays; the unlink goes on', async () => {
    const db = familia();
    antesDas(db, DOC, 1, () => {
      guardar(db, { ficha: FICHA_GUARDADA, fichaEm: AGORA_MS });
    });
    expect(await desvincular(db)).toEqual(desvinculado(3));
    expect(db.ler(DOC)).toMatchObject({ ficha: FICHA_GUARDADA, fichaEm: AGORA_MS });
  });

  it('a fact written before every save ⇒ `em-conflito`, nothing deleted; NEAR-MISS: before all but the last ⇒ saved', async () => {
    for (const [n, esperado] of [
      [MAX_TENTATIVAS_INICIO_LI, { kind: 'em-conflito', apagados: 0 }],
      [MAX_TENTATIVAS_INICIO_LI - 1, desvinculado(3, { fichaSalva: true })],
    ] as const) {
      const db = familia();
      guardar(db);
      antesDas(db, DOC, n, (i) => mexer(db, DOC, { ocultos: { [FILHO_A]: 501 + i } }));
      expect(await desvincular(db)).toEqual(esperado);
      expect(apagados(db)).toHaveLength(esperado.apagados);
    }
  });

  it('a Pausar started between the check and the deletes ⇒ unlinked, its document as it left it', async () => {
    const db = familia();
    guardar(db, { ficha: FICHA_GUARDADA });
    const pausar = { acao: ACAO_ANUNCIO_LI.pausar, estado: E.executando, execucao: 'exec-2' };
    antesDas(db, LINK_A, 1, () => mexer(db, DOC, pausar));
    expect(await desvincular(db)).toEqual(desvinculado(3));
    expect(db.ler(DOC)).toMatchObject(pausar);
  });

  it('⚠️ alerts raised while the links went ⇒ closed: the clock is read after the deletes', async () => {
    const db = familia();
    let agora = AGORA_MS;
    db.antesDaProximaEscrita(link(RAIZ, '500'), async () => {
      agora += 5_000;
      await avisar(db, agora - 1);
    });
    expect(await desvincular(db, 'familia', () => agora)).toMatchObject({ avisosFechados: 2 });
    expect(abertos(db)).toEqual([false, false]);
  });

  it('⚠️ a delete that fails ⇒ its error once no delete still runs, the ones not yet tried left; the same unlink finishes', async () => {
    const db = familia();
    const primeira = 510;
    const outras = Array.from({ length: 39 }, (_, i) => 511 + i);
    for (const id of [primeira, ...outras]) {
      seedProduto(db, `prod-extra-${String(id)}`, { paiId: RAIZ, ordem: id });
      seedLinkFilho(db, `prod-extra-${String(id)}`, String(id), CONTA, id);
    }
    for (const id of outras) {
      // Slower than the failure: still on their way when it lands.
      db.antesDaProximaEscrita(link(`prod-extra-${String(id)}`, String(id)), async () => {
        await new Promise((r) => setTimeout(r, 5));
      });
    }
    const falha = grpc(14, 'UNAVAILABLE');
    const daFalha = link(`prod-extra-${String(primeira)}`, String(primeira));
    db.falharEscrita(daFalha, falha);
    await expect(desvincular(db)).rejects.toBe(falha);
    const foram = apagados(db).length;
    expect(foram).toBeGreaterThan(0);
    expect(foram).toBeLessThan(CONCORRENCIA_DESVINCULAR_LI);
    await new Promise((r) => setTimeout(r, 30));
    expect(apagados(db)).toHaveLength(foram);
    expect(db.ler(link(RAIZ, '500'))).toBeDefined();

    db.falharEscrita(daFalha, null);
    expect(await desvincular(db)).toEqual(desvinculado(43 - foram));
  });
});

describe('published again as another store product', () => {
  /** The family sent once with its photo, then an open write of the old product, a field it held lost. */
  async function comEscritaAberta() {
    const rig = montarEnviarLi({
      filas: 'abertas',
      familia: { raiz: PRECO_DA_RAIZ_ENVIAR_LI, fotos: { raiz: ['arq-1'] } },
    });
    await enviar(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, fotos: { idLi: ID_PAI_ANUNCIO_LI } });
    expect(fotosPostadasLi(rig)).toHaveLength(1);
    const resumo = {
      ecoados: { [CAMPO_PRODUTO_LI.mpn]: 'x' },
      enviados: {},
      tinhaPreco: false,
      estoqueGerenciado: false,
    };
    const emEscrita = {
      [RAIZ]: { idLi: ID_PAI_ANUNCIO_LI, resumo, vezes: 1, despacho: 'd-velho', em: 0 },
    };
    mexer(rig.db, rig.caminhos.doc, { emEscrita });
    return { rig, emEscrita };
  }
  async function enviar(rig: RigEnviarLi): Promise<void> {
    await rig.iniciarEnviar({ mostrar: true });
    await rig.rodarTudo();
    expect(rig.invariantesPublicacao()).toEqual([]);
  }

  it('the photos posted again and nothing judged lost: the photo record and the open write of the old product count for nothing', async () => {
    const { rig, emEscrita } = await comEscritaAberta();
    expect(await desvincular(rig.db, 'familia', () => rig.relogio.agoraMs)).toMatchObject({
      kind: 'desvinculado',
      apagados: 2,
    });
    expect(rig.lido()).toMatchObject({ emEscrita, fotos: { idLi: ID_PAI_ANUNCIO_LI } });
    rig.p.estado.produtos.delete(ID_PAI_ANUNCIO_LI);
    rig.p.estado.produtos.delete(ID_FILHO_ANUNCIO_LI);

    await enviar(rig);
    expect(rig.registroDosPosts.map((p) => p.corpo.sku)).toEqual(['SKU-A', 'SKU-A-1']);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, codigo: null });
    const [antes, depois] = fotosPostadasLi(rig);
    expect(depois).toEqual(antes);
    expect(fotosPostadasLi(rig)).toHaveLength(2);
  });

  it('NEAR-MISS: still linked ⇒ that open write counts: `dado-perdido`', async () => {
    const { rig } = await comEscritaAberta();
    await enviar(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.dadoPerdido });
  });
});
