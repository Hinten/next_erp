/**
 * The `mostrar` step of a variation a publish holds hidden, through the Enviar rig: a variation new
 * beside a main product the store already has, created, priced and stocked, then shown; and a
 * variation an earlier run left hidden, finished by this one; then a whole family created by one
 * Enviar, the gate that shows its main product, a Pausar taking each new step over, and what each
 * step costs at its worst. Every run ends by checking what every publish keeps and what every queued
 * task keeps (`conferir`). Invented values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { estoqueCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  type EtapaAnuncioLi,
  MOTIVO_NAO_CHEGOU_LI,
  type MotivoNaoChegouLi,
  makeEstoqueUid,
  paramsNaoChegouLi,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { MODO_LI, VALVULA_ENV_LI } from '../core/valvulas';
import { type DocData, asDb, grpc } from '../testing/fakeDb';
import { AGORA_MS, caminhoCredencial } from '../testing/fixtures';
import {
  GRADE_ANUNCIO_LI,
  ID_FILHO_ANUNCIO_LI,
  gravarProdutoApagandoLi,
} from '../testing/lojaAnuncioLi';
import { linhaEstoqueLi, respostaJson } from '../testing/plataformaEscritaLi';
import { uriOpcaoLi, uriProdutoLi } from '../testing/produtosLi';
import {
  CONTA_ENVIAR_LI,
  DEPOSITO_ENVIAR_LI,
  FILHO_2_ENVIAR_LI,
  FILHO_ENVIAR_LI,
  ID_NOVO_ENVIAR_LI,
  type OpcoesRigEnviarLi,
  PASSOS_COM_FOTOS_LI,
  PRECO_DA_RAIZ_ENVIAR_LI,
  RAIZ_ENVIAR_LI,
  type RigEnviarLi,
  ateOPassoLi,
  montarComFilhoNovoLi,
  montarEnviarLi,
} from '../testing/rigEnviarLi';
import { desfechoStatusLi } from '../testing/rigStatusLi';
import { mensagemDoErroLi } from './estadoAnuncio';
import { PIOR_PASSO_ANUNCIO_LI_MS } from './passosStatus';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('enviarPublicacao.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const E = ESTADO_ANUNCIO_LI;
const C = CODIGO_ANUNCIO_LI;
const N = CODIGO_NOTA_ANUNCIO_LI;
const NOVO = ID_NOVO_ENVIAR_LI;
const DETALHE = `/v1/produto/${String(NOVO)}/`;
const PRODUTO = `/v1/produto/${String(NOVO)}`;
const OCULTO = { [FILHO_2_ENVIAR_LI]: NOVO };

/** Both invariants of the rig, after every run. */
function conferir(rig: RigEnviarLi): void {
  expect(rig.invariantesPublicacao()).toEqual([]);
  expect(rig.invariantesFilas()).toEqual([]);
}

/** A new variation and a click on Enviar, run until its `mostrar` waits. */
async function ateMostrar(o: OpcoesRigEnviarLi = {}): Promise<RigEnviarLi> {
  const rig = await montarComFilhoNovoLi(o);
  await rig.iniciarEnviar();
  await ateOPassoLi(rig, FILHO_2_ENVIAR_LI, ETAPA_ANUNCIO_LI.mostrar);
  return rig;
}

/** The created variation's detail, as the store holds it (writes to it change the store). */
function novoNaLoja(rig: RigEnviarLi): DocData {
  const d = rig.p.estado.produtos.get(NOVO);
  if (d === undefined) throw new Error('a loja não tem a variação criada');
  return d;
}

const shows = (rig: RigEnviarLi) => rig.p.enviados('PUT', PRODUTO).length;

/** The created variation's link document. */
const vinculo = (rig: RigEnviarLi) =>
  rig.db.ler(`produtos/${FILHO_2_ENVIAR_LI}/produtolojaintegrada/${String(NOVO)}`);

/** A hidden variation's error end, as the card says it (default: the new one, read hidden). */
function naoChegou(
  fluxo: 'preco' | 'estoque',
  motivo: MotivoNaoChegouLi,
  rotulo = 'SKU-A-2',
  ocultos: DocData = OCULTO,
  visivel = false,
) {
  const codigo = fluxo === 'preco' ? C.precoNaoChegou : C.estoqueNaoChegou;
  const params = paramsNaoChegouLi(fluxo, motivo, rotulo, visivel);
  const mensagem = mensagemDoErroLi(ACAO_ANUNCIO_LI.enviar, { codigo, params });
  return { estado: E.erro, codigo, mensagem, ocultos };
}

/** The new variation's error end when the store's read showed it. */
const naoChegouVisivel = (fluxo: 'preco' | 'estoque', motivo: MotivoNaoChegouLi) =>
  naoChegou(fluxo, motivo, 'SKU-A-2', OCULTO, true);

/** Where a show the store answered with a variation shown with its price and stock ends. */
const MOSTRADA = { estado: E.concluido, ocultos: {} };

/**
 * The job as `esperado` says: its fields as `toMatchObject` reads them, but `ocultos` and `emEscrita`
 * whole (an empty map inside `toMatchObject` matches any map).
 */
function lidoComo(rig: RigEnviarLi, esperado: Readonly<Record<string, unknown>>): void {
  const { ocultos, emEscrita, ...resto } = esperado;
  expect(rig.lido()).toMatchObject(resto);
  if (ocultos !== undefined) expect(rig.lido().ocultos).toEqual(ocultos);
  if (emEscrita !== undefined) expect(rig.lido().emEscrita).toEqual(emEscrita);
}

describe('mostrar: a created variation, once priced and stocked', () => {
  it('shown: its read, ONE PUT of the edit with `ativo: true`, the read-back; it leaves `ocultos`, its link says shown', async () => {
    // A photo to send, so a step follows the variation's last one.
    const rig = await ateMostrar({ familia: { fotos: { raiz: ['arq-1'] } } });
    expect(vinculo(rig)?.ativo).toBe(false);
    const antes = rig.p.chamadas().length;
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(rig.p.chamadas().slice(antes)).toEqual([
      `GET ${DETALHE}`,
      `PUT ${PRODUTO}`,
      `GET ${DETALHE}`,
    ]);
    const corpo = rig.registroDosPuts.at(-1)?.corpo ?? {};
    expect(corpo).toMatchObject({ sku: 'SKU-A-2', ativo: true, categorias: null });
    expect(corpo).not.toHaveProperty('imagens');
    expect(rig.lido().ocultos).toEqual({});
    expect(vinculo(rig)?.ativo).toBe(true);
    await rig.rodarTudo();
    lidoComo(rig, MOSTRADA);
    expect(rig.lido().avisos.map((n) => n.codigo)).not.toContain(N.opcoesDiferentes);
    expect(rig.filaPreco.chamadas.map((c) => c.payload.produtoId)).not.toContain(FILHO_2_ENVIAR_LI);
    conferir(rig);
  });

  it('already shown by the store ⇒ its read only, no PUT; it leaves `ocultos`', async () => {
    const rig = await ateMostrar();
    novoNaLoja(rig).ativo = true;
    const antes = rig.p.chamadas().length;
    await rig.rodarProxima();
    expect(rig.p.chamadas().slice(antes)).toEqual([`GET ${DETALHE}`]);
    expect(rig.lido().ocultos).toEqual({});
    conferir(rig);
  });

  it.each([
    ['0.00', naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado), 0],
    [null, naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado), 0],
    ['0.01', MOSTRADA, 1],
  ])('the store’s price %s before the step ⇒ %o', async (preco, fim, n) => {
    const rig = await ateMostrar();
    novoNaLoja(rig).preco_cheio = preco;
    await rig.rodarTudo();
    lidoComo(rig, fim);
    expect(shows(rig)).toBe(n);
    conferir(rig);
  });

  it.each([
    [{ gerenciado: false }, naoChegou('estoque', MOTIVO_NAO_CHEGOU_LI.estoqueSemControle), 0],
    [{ quantidade: 0, quantidade_disponivel: 0 }, MOSTRADA, 1],
  ])('the store’s stock row %o before the step ⇒ %o', async (linha, fim, n) => {
    const rig = await ateMostrar();
    Object.assign(rig.p.estado.estoque.get(NOVO) ?? {}, linha);
    await rig.rodarTudo();
    lidoComo(rig, fim);
    expect(shows(rig)).toBe(n);
    conferir(rig);
  });

  it('a price zero on a variation the store already shows ⇒ the price end saying it is shown, never taken as shown', async () => {
    const rig = await ateMostrar();
    Object.assign(novoNaLoja(rig), { ativo: true, preco_cheio: '0.00' });
    await rig.rodarTudo();
    lidoComo(rig, naoChegouVisivel('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado));
    expect(rig.lido().mensagem).toContain('SKU-A-2 foi criado e está visível na loja.');
    conferir(rig);
  });

  it('removed in the store ⇒ the job ends `produto-removido`, no PUT; it stays hidden', async () => {
    const rig = await ateMostrar();
    novoNaLoja(rig).removido = true;
    await rig.rodarTudo();
    expect(shows(rig)).toBe(0);
    lidoComo(rig, { estado: E.erro, codigo: C.produtoRemovido, ocultos: OCULTO, problemas: [] });
    expect(rig.pendentes()).toBe(0);
    conferir(rig);
  });

  it('a read-back that does not read ⇒ a look with the entry kept; the next read finds it shown, with no second PUT', async () => {
    const rig = await ateMostrar();
    rig.p.fila.push((r) =>
      r.metodo === 'GET' && r.caminho === DETALHE && shows(rig) > 0 ? respostaJson(500, {}) : null,
    );
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(rig.lido().ocultos).toEqual(OCULTO);
    await rig.rodarTudo();
    expect(shows(rig)).toBe(1);
    lidoComo(rig, { ...MOSTRADA, emEscrita: {} });
    conferir(rig);
  });

  it('a store that keeps it hidden after the PUT ⇒ looks until the member’s pause cap; never leaves `ocultos`', async () => {
    const rig = await ateMostrar({
      loja: {
        gravacaoProduto: (corpo, detalhe, estoque) =>
          gravarProdutoApagandoLi([])({ ...corpo, ativo: false }, detalhe, estoque),
      },
    });
    await rig.rodarTudo();
    expect(shows(rig)).toBeGreaterThan(0);
    lidoComo(rig, {
      estado: E.erro,
      codigo: C.lojaNaoRespondeu,
      ocultos: OCULTO,
    });
    conferir(rig);
  });

  it('options the store holds otherwise ⇒ the options note, and shown', async () => {
    const rig = await ateMostrar();
    novoNaLoja(rig).variacoes = [uriOpcaoLi(GRADE_ANUNCIO_LI, 599)];
    await rig.rodarTudo();
    lidoComo(rig, MOSTRADA);
    expect(rig.lido().avisos).toContainEqual(
      expect.objectContaining({ codigo: N.opcoesDiferentes, itens: ['SKU-A-2'] }),
    );
    conferir(rig);
  });

  it('the show PUT refused (400) ⇒ the job ends with the store’s refusal; it stays hidden', async () => {
    const rig = await ateMostrar();
    rig.p.fila.push((r) =>
      r.metodo === 'PUT' && r.caminho === PRODUTO ? respostaJson(400, {}) : null,
    );
    await rig.rodarTudo();
    expect(shows(rig)).toBe(1);
    lidoComo(rig, { estado: E.erro, codigo: C.recusadoPelaLoja, ocultos: OCULTO, problemas: [] });
    conferir(rig);
  });

  it.each([
    ['preco_cheio', naoChegouVisivel('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado)],
    ['estoque_gerenciado', naoChegouVisivel('estoque', MOTIVO_NAO_CHEGOU_LI.estoqueSemControle)],
    ['seo_title', MOSTRADA],
  ])('a store that empties `%s` on a product PUT ⇒ %o', async (campo, fim) => {
    const rig = await ateMostrar({ loja: { gravacaoProduto: gravarProdutoApagandoLi([campo]) } });
    await rig.rodarTudo();
    expect(shows(rig)).toBe(1);
    lidoComo(rig, fim);
    conferir(rig);
  });

  it('already shown by the store ⇒ its link says shown, from the step’s own read', async () => {
    const rig = await ateMostrar();
    novoNaLoja(rig).ativo = true;
    expect(vinculo(rig)?.ativo).toBe(false);
    await rig.rodarProxima();
    expect(shows(rig)).toBe(0);
    expect(vinculo(rig)?.ativo).toBe(true);
  });

  it('a store that empties the price on the show PUT ⇒ the price end saying it is shown; the show’s fingerprint released', async () => {
    const rig = await ateMostrar({
      loja: { gravacaoProduto: gravarProdutoApagandoLi(['preco_cheio']) },
    });
    await rig.rodarTudo();
    expect(shows(rig)).toBe(1);
    lidoComo(rig, {
      ...naoChegouVisivel('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado),
      emEscrita: {},
    });
  });

  it('a read-back that does not read, then found shown ⇒ ONE PUT; the fingerprint held during the look, then released', async () => {
    const rig = await ateMostrar();
    rig.p.fila.push((r) =>
      r.metodo === 'GET' && r.caminho === DETALHE && shows(rig) > 0 ? respostaJson(500, {}) : null,
    );
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    expect(Object.keys(rig.lido().emEscrita)).toEqual([FILHO_2_ENVIAR_LI]);
    await rig.rodarTudo();
    expect(shows(rig)).toBe(1);
    lidoComo(rig, { estado: E.concluido, ocultos: {}, emEscrita: {} });
  });

  it('a read-back that does not read, then a price zero ⇒ the price end saying it is shown; the fingerprint released', async () => {
    const rig = await ateMostrar();
    rig.p.fila.push((r) =>
      r.metodo === 'GET' && r.caminho === DETALHE && shows(rig) > 0 ? respostaJson(500, {}) : null,
    );
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('pausa');
    novoNaLoja(rig).preco_cheio = '0.00';
    await rig.rodarTudo();
    expect(shows(rig)).toBe(1);
    lidoComo(rig, {
      ...naoChegouVisivel('preco', MOTIVO_NAO_CHEGOU_LI.precoZerado),
      emEscrita: {},
    });
  });

  it('the store’s stock flag empty (`null`) before the step ⇒ the stock end, no show', async () => {
    const rig = await ateMostrar();
    const linha = rig.p.estado.estoque.get(NOVO);
    if (linha === undefined) throw new Error('sem a linha de estoque da variação nova');
    linha.gerenciado = null;
    await rig.rodarTudo();
    lidoComo(rig, naoChegou('estoque', MOTIVO_NAO_CHEGOU_LI.estoqueSemControle));
    expect(shows(rig)).toBe(0);
  });

  it('the store’s `ativo` empty (`null`) before the step ⇒ not taken as shown: no PUT, the job ends `sem-copia-segura`, still hidden', async () => {
    const rig = await ateMostrar();
    novoNaLoja(rig).ativo = null;
    await rig.rodarTudo();
    expect(shows(rig)).toBe(0);
    lidoComo(rig, { estado: E.erro, codigo: C.semCopiaSegura, ocultos: OCULTO, problemas: [] });
  });

  it('NEAR-MISS: a new variation whose link now names another store id than the hidden map at its show ⇒ `falha-interna`, no call', async () => {
    const rig = await ateMostrar();
    const caminho = `produtos/${FILHO_2_ENVIAR_LI}/produtolojaintegrada/${String(NOVO)}`;
    rig.db.seed(caminho, { ...rig.db.ler(caminho), id: 70_999 });
    const antes = rig.p.chamadas().length;
    await rig.rodarTudo();
    lidoComo(rig, { estado: E.erro, codigo: C.falhaInterna, ocultos: OCULTO });
    expect(rig.p.chamadas().slice(antes)).toEqual([]);
  });

  it('a listing dry run ⇒ `simulado`, the note counting the SKU once, no price or stock call', async () => {
    const rig = await montarComFilhoNovoLi({ valvula: MODO_LI.dryRun });
    await rig.iniciarEnviar();
    await rig.rodarTudo();
    expect(rig.lido().estado).toBe(E.simulado);
    expect(rig.lido().avisos.filter((n) => n.codigo === N.simulacao)).toEqual([
      expect.objectContaining({ itens: ['SKU-A-2'] }),
    ]);
    expect(rig.p.chamadas().filter((c) => /produto_(preco|estoque)/.test(c))).toEqual([]);
    expect(rig.registroDosPosts).toEqual([]);
    conferir(rig);
  });
});

/* -------------------------------------------------------------------------- */
/*                 A variation an earlier run left hidden                      */
/* -------------------------------------------------------------------------- */

const FILHO = FILHO_ENVIAR_LI;
const DETALHE_FILHO = `/v1/produto/${String(ID_FILHO_ANUNCIO_LI)}/`;
const PRODUTO_FILHO = `/v1/produto/${String(ID_FILHO_ANUNCIO_LI)}`;
const ESTOQUE_FILHO = `/v1/produto_estoque/${String(ID_FILHO_ANUNCIO_LI)}`;
const ANTES = { [FILHO]: ID_FILHO_ANUNCIO_LI };

interface OpcoesOculto {
  /** Over the store's stock row of `prod-filho-1` (default: unmanaged, quantity 0). */
  readonly linha?: DocData;
  /** Over the store's detail of `prod-filho-1` (default: hidden, its price near the ERP's 50). */
  readonly filho?: DocData;
  /** The id the earlier run's `ocultos` entry names (default: the one its link names). */
  readonly idOculto?: number;
  readonly ambiente?: Readonly<Record<string, string>>;
  /** No ERP stock record of `prod-filho-1`. */
  readonly semRegistro?: true;
}

/**
 * The store's family with `prod-filho-1` hidden, `ocultos` naming it as an earlier run left it, and
 * a click on Enviar.
 */
async function comOcultoAnterior(o: OpcoesOculto = {}): Promise<RigEnviarLi> {
  const rig = montarEnviarLi({
    passos: PASSOS_COM_FOTOS_LI,
    filas: 'abertas',
    filho: { ativo: false, preco_cheio: '40.00', ...o.filho },
    familia: { raiz: PRECO_DA_RAIZ_ENVIAR_LI },
    ...(o.ambiente === undefined ? {} : { ambiente: o.ambiente }),
  });
  const id = ID_FILHO_ANUNCIO_LI;
  rig.p.estado.estoque.set(id, linhaEstoqueLi(id, { gerenciado: false, ...o.linha }));
  if (o.semRegistro === true) {
    const registro = makeEstoqueUid(FILHO, DEPOSITO_ENVIAR_LI);
    await estoqueCollection.docRef(asDb(rig.db), { produtoId: FILHO }, registro).delete();
  }
  await rig.iniciarEnviar();
  rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), ocultos: { [FILHO]: o.idOculto ?? id } });
  return rig;
}

const doFilho = (chamadas: readonly { readonly payload: object }[]) =>
  chamadas.map((c) => c.payload).filter((t) => 'produtoId' in t && t.produtoId === FILHO);

const diretas = (rig: RigEnviarLi) =>
  rig.p.chamadas().filter((c) => /\/produto_(preco|estoque)\//.test(c));

describe('a variation an earlier run left hidden, finished by this Enviar', () => {
  it('NEAR-MISS: a linked variation at its `preco` step that the hidden map no longer names ⇒ `falha-interna`, no call', async () => {
    const rig = await comOcultoAnterior();
    await ateOPassoLi(rig, FILHO, ETAPA_ANUNCIO_LI.preco);
    rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), ocultos: {} });
    const antes = rig.p.chamadas().length;
    await rig.rodarTudo();
    lidoComo(rig, { estado: E.erro, codigo: C.falhaInterna });
    expect(rig.p.chamadas().slice(antes)).toEqual([]);
    conferir(rig);
  });

  it('a listing dry run ⇒ only reads: `simulado`, the show’s note naming the hidden variation, no price, stock or show call', async () => {
    const rig = await comOcultoAnterior({ ambiente: { [VALVULA_ENV_LI.anuncio]: MODO_LI.dryRun } });
    await rig.rodarTudo();
    lidoComo(rig, { estado: E.simulado, ocultos: ANTES });
    expect(rig.lido().avisos.filter((n) => n.codigo === N.simulacao)).toEqual([
      expect.objectContaining({ itens: ['SKU-A-1'] }),
    ]);
    expect(rig.p.chamadas().filter((c) => !c.startsWith('GET '))).toEqual([]);
    conferir(rig);
  });

  it('hidden, its stock unmanaged ⇒ `corpo` reads it and sends nothing; its price, its stock and its show follow; no POST', async () => {
    const rig = await comOcultoAnterior();
    await ateOPassoLi(rig, FILHO, ETAPA_ANUNCIO_LI.corpo);
    const antes = rig.p.chamadas().length;
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('passo');
    expect(rig.p.chamadas().slice(antes)).toEqual([`GET ${DETALHE_FILHO}`]);
    expect(rig.lido().passo).toMatchObject({ produtoId: FILHO, etapa: ETAPA_ANUNCIO_LI.preco });
    await rig.rodarTudo();
    const doMembro = rig.registroDosPuts.filter((p) => p.membro === FILHO);
    expect(doMembro.map((p) => [p.caminho, p.etapa])).toEqual([
      [`/v1/produto_preco/${String(ID_FILHO_ANUNCIO_LI)}`, ETAPA_ANUNCIO_LI.preco],
      [ESTOQUE_FILHO, ETAPA_ANUNCIO_LI.estoque],
      [PRODUTO_FILHO, ETAPA_ANUNCIO_LI.mostrar],
    ]);
    expect(doMembro[1]?.corpo).toMatchObject({ gerenciado: true, quantidade: 3 });
    expect(rig.registroDosPosts).toEqual([]);
    lidoComo(rig, MOSTRADA);
    conferir(rig);
  });

  it.each([
    [
      'managed, never stocked in the ERP ⇒ its stock kept: no stock call, the never-stocked note',
      { gerenciado: true, quantidade: 5, quantidade_disponivel: 5 },
      true,
      [],
      0,
      [N.semEstoqueNoErp],
    ],
    [
      'NEAR-MISS managed, stocked in the ERP ⇒ the stock run writes 3',
      { gerenciado: true, quantidade: 5, quantidade_disponivel: 5 },
      undefined,
      [3],
      3,
      [],
    ],
    [
      'NEAR-MISS unmanaged, never stocked in the ERP ⇒ the stock run writes 0, the zero note',
      {},
      true,
      [0],
      3,
      [N.novasComZero],
    ],
  ] as const)('hidden, %s', async (_, linha, semRegistro, quantidades, chamadas, notas) => {
    const rig = await comOcultoAnterior({
      linha,
      ...(semRegistro === undefined ? {} : { semRegistro }),
    });
    await rig.rodarTudo();
    const puts = rig.registroDosPuts.filter((p) => p.caminho === ESTOQUE_FILHO);
    expect(puts.map((p) => p.corpo.quantidade)).toEqual(quantidades);
    expect(rig.p.chamadas().filter((c) => c.includes('/produto_estoque/'))).toHaveLength(chamadas);
    const ditas = rig
      .lido()
      .avisos.filter((n) => n.codigo === N.semEstoqueNoErp || n.codigo === N.novasComZero);
    expect(ditas).toEqual(
      notas.map((codigo) => expect.objectContaining({ codigo, itens: ['SKU-A-1'] })),
    );
    expect(rig.p.enviados('PUT', PRODUTO_FILHO)).toHaveLength(1);
    lidoComo(rig, MOSTRADA);
    conferir(rig);
  });

  it.each([
    ['a rise', '10.00'],
    ['a fall', '100.00'],
  ])(
    'hidden, its price in the store too far from the ERP’s (%s) ⇒ `preco-nao-chegou`, no price, stock or show PUT; it stays hidden',
    async (_, preco) => {
      const rig = await comOcultoAnterior({ filho: { preco_cheio: preco } });
      await rig.rodarTudo();
      expect(rig.registroDosPuts.filter((p) => p.membro === FILHO)).toEqual([]);
      expect(rig.p.chamadas().filter((c) => c.includes('/produto_estoque/'))).toEqual([]);
      lidoComo(rig, naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.variacaoSuspeita, 'SKU-A-1', ANTES));
      conferir(rig);
    },
  );

  it.each([
    ['none', null],
    ['zero', '0.00'],
  ])(
    'NEAR-MISS: hidden, no price in the store yet (%s) ⇒ it takes its first price, however large',
    async (_, preco) => {
      const rig = await comOcultoAnterior({ filho: { preco_cheio: preco } });
      await rig.rodarTudo();
      const puts = rig.registroDosPuts.filter((p) => p.etapa === ETAPA_ANUNCIO_LI.preco);
      expect(puts.map((p) => p.caminho)).toEqual([
        `/v1/produto_preco/${String(ID_FILHO_ANUNCIO_LI)}`,
      ]);
      expect(rig.p.enviados('PUT', PRODUTO_FILHO)).toHaveLength(1);
      lidoComo(rig, MOSTRADA);
      conferir(rig);
    },
  );

  it('shown in the store since, its stock managed ⇒ edited as a visible variation: its queue tasks, no direct run, no show; it leaves `ocultos`', async () => {
    const rig = await comOcultoAnterior({ filho: { ativo: true }, linha: { gerenciado: true } });
    await rig.rodarTudo();
    expect(diretas(rig)).toEqual([]);
    expect(rig.p.enviados('PUT', PRODUTO_FILHO)).toEqual([]);
    expect(doFilho(rig.filaPreco.chamadas)).toEqual([
      expect.objectContaining({ origem: 'manual', geracao: 0 }),
    ]);
    expect(doFilho(rig.filaEstoque.chamadas)).toEqual([
      expect.objectContaining({ origem: 'publicacao', geracao: 0 }),
    ]);
    lidoComo(rig, MOSTRADA);
    conferir(rig);
  });

  it.each([
    ['stocked in the ERP ⇒ its stock run writes 3', undefined, 3, [], []],
    [
      'never stocked in the ERP ⇒ its stock run writes 0, the zero note',
      true,
      0,
      [N.novasComZero],
      [N.semEstoqueNoErp],
    ],
  ] as const)(
    'shown in the store since, its stock unmanaged, %s; then edited as a visible variation, its price queued',
    async (_, semRegistro, quantidade, notas, notasDaFila) => {
      const rig = await comOcultoAnterior({
        filho: { ativo: true, preco_cheio: '50.00' },
        ...(semRegistro === undefined ? {} : { semRegistro }),
      });
      await ateOPassoLi(rig, FILHO, ETAPA_ANUNCIO_LI.corpo);
      const antes = rig.p.chamadas().length;
      await rig.rodarProxima();
      expect(rig.p.chamadas().slice(antes)).toEqual([`GET ${DETALHE_FILHO}`]);
      expect(rig.lido().ocultos).toEqual(ANTES);
      expect(rig.lido().passo).toMatchObject({ produtoId: FILHO, etapa: ETAPA_ANUNCIO_LI.estoque });
      await rig.rodarTudo();
      const doMembro = rig.registroDosPuts.filter((p) => p.membro === FILHO);
      expect(doMembro.map((p) => [p.caminho, p.etapa])).toEqual([
        [ESTOQUE_FILHO, ETAPA_ANUNCIO_LI.estoque],
      ]);
      expect(doMembro[0]?.corpo).toMatchObject({ gerenciado: true, quantidade });
      expect(rig.p.estado.estoque.get(ID_FILHO_ANUNCIO_LI)).toMatchObject({ gerenciado: true });
      expect(rig.p.enviados('PUT', PRODUTO_FILHO)).toEqual([]);
      expect(diretas(rig).filter((c) => c.includes('/produto_preco/'))).toEqual([]);
      expect(doFilho(rig.filaPreco.chamadas)).toEqual([
        expect.objectContaining({ origem: 'manual', geracao: 0 }),
      ]);
      const codigos = rig.lido().avisos.map((n) => n.codigo);
      for (const n of [...notas, ...notasDaFila]) expect(codigos).toContain(n);
      lidoComo(rig, MOSTRADA);
      conferir(rig);
    },
  );

  it('NEAR-MISS: shown in the store since, its stock unmanaged and the stock run refused ⇒ `estoque-nao-chegou` saying it is shown; it stays in `ocultos`', async () => {
    const rig = await comOcultoAnterior({ filho: { ativo: true, preco_cheio: '50.00' } });
    rig.p.fila.push((r) =>
      r.metodo === 'PUT' && r.caminho === ESTOQUE_FILHO ? respostaJson(400, {}) : null,
    );
    await rig.rodarTudo();
    const fim = naoChegou('estoque', MOTIVO_NAO_CHEGOU_LI.recusado, 'SKU-A-1', ANTES, true);
    lidoComo(rig, fim);
    expect(rig.lido().mensagem).toContain('SKU-A-1 foi criado e está visível na loja.');
    expect(rig.p.enviados('PUT', PRODUTO_FILHO)).toEqual([]);
    conferir(rig);
  });

  it.each([
    ['removed', { removido: true }, C.produtoRemovido],
    ['under another SKU', { sku: 'SKU-X' }, C.skuDiferente],
  ])(
    'hidden and %s in the store ⇒ ONE problem for it, no price, stock or show call; it stays in `ocultos`',
    async (_, filho, codigo) => {
      const rig = await comOcultoAnterior({ filho: { ativo: false, ...filho } });
      await rig.rodarTudo();
      expect(diretas(rig)).toEqual([]);
      expect(rig.p.enviados('PUT', PRODUTO_FILHO)).toEqual([]);
      lidoComo(rig, { estado: E.erro, codigo: C.comProblemas, ocultos: ANTES });
      expect(rig.lido().problemas).toEqual([expect.objectContaining({ produtoId: FILHO, codigo })]);
      conferir(rig);
    },
  );

  it('hidden and removed in the store ⇒ its link mirrors the removal its `corpo` read', async () => {
    const rig = await comOcultoAnterior({ filho: { ativo: false, removido: true } });
    await rig.rodarTudo();
    expect(rig.lido().codigo).toBe(C.comProblemas);
    expect(rig.db.ler(`produtos/${FILHO}/produtolojaintegrada/link-501`)?.removido).toBe(true);
  });

  it('hidden, `ativo` empty (`null`) ⇒ not taken as shown: priced and stocked, then a no-safe-copy problem at its show', async () => {
    const rig = await comOcultoAnterior({ filho: { ativo: null } });
    await rig.rodarTudo();
    const doMembro = rig.registroDosPuts.filter((p) => p.membro === FILHO);
    expect(doMembro.map((p) => p.etapa)).toEqual([
      ETAPA_ANUNCIO_LI.preco,
      ETAPA_ANUNCIO_LI.estoque,
    ]);
    expect(rig.lido().ocultos).toEqual(ANTES);
    expect(rig.lido().problemas).toEqual([
      expect.objectContaining({ produtoId: FILHO, codigo: C.semCopiaSegura }),
    ]);
  });

  it('hidden, its stock flag empty (`null`), never stocked in the ERP ⇒ not taken as managed: the stock run reads it and ends on that read', async () => {
    const rig = await comOcultoAnterior({ linha: { gerenciado: null }, semRegistro: true });
    await rig.rodarTudo();
    expect(rig.p.chamadas().filter((c) => c.includes('/produto_estoque/'))).toEqual([
      `GET ${ESTOQUE_FILHO}`,
    ]);
    lidoComo(rig, naoChegou('estoque', MOTIVO_NAO_CHEGOU_LI.leitura, 'SKU-A-1', ANTES));
    expect(rig.lido().avisos.map((n) => n.codigo)).not.toContain(N.semEstoqueNoErp);
  });

  it('a linked variation at its `mostrar` step that the hidden map no longer names ⇒ shown by an earlier dispatch: the step calls nothing, no show, the job goes on', async () => {
    const rig = await comOcultoAnterior();
    await ateOPassoLi(rig, FILHO, ETAPA_ANUNCIO_LI.mostrar);
    rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), ocultos: {} });
    const antes = rig.p.chamadas().length;
    // The family has no photo anywhere, so this is the run's last step.
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('fim');
    expect(rig.p.chamadas().slice(antes)).toEqual([]);
    expect(rig.p.enviados('PUT', PRODUTO_FILHO)).toEqual([]);
    lidoComo(rig, { estado: E.concluido, ocultos: {}, problemas: [] });
  });

  it('NEAR-MISS: `ocultos` naming another store id than its link ⇒ not believed hidden: the plain edit and its queue tasks; the entry left as it is', async () => {
    const rig = await comOcultoAnterior({ idOculto: 999 });
    await rig.rodarTudo();
    expect(diretas(rig)).toEqual([]);
    expect(rig.p.enviados('PUT', PRODUTO_FILHO)).toEqual([]);
    expect(doFilho(rig.filaPreco.chamadas)).toEqual([
      expect.objectContaining({ origem: 'manual', geracao: 0 }),
    ]);
    lidoComo(rig, { estado: E.concluido, ocultos: { [FILHO]: 999 } });
    conferir(rig);
  });

  it('hidden, with the price valve off ⇒ the main product and the variation read, nothing sent; `preco-nao-chegou` "desligado"', async () => {
    const rig = await comOcultoAnterior({ ambiente: { [VALVULA_ENV_LI.preco]: MODO_LI.off } });
    await rig.rodarTudo();
    expect(rig.p.chamadas()).toEqual(['GET /v1/produto/500/', `GET ${DETALHE_FILHO}`]);
    lidoComo(rig, naoChegou('preco', MOTIVO_NAO_CHEGOU_LI.desligado, 'SKU-A-1', ANTES));
    conferir(rig);
  });
});

/* -------------------------------------------------------------------------- */
/*            A whole family created by one Enviar, and the gate               */
/* -------------------------------------------------------------------------- */

const RAIZ = RAIZ_ENVIAR_LI;
const FILHO_2 = FILHO_2_ENVIAR_LI;
/** The ids the store gives the family's creates, in order. */
const [ID_RAIZ, ID_1, ID_2] = [70_001, 70_002, 70_003];
const PUT_RAIZ = `/v1/produto/${String(ID_RAIZ)}`;
const FOTOS = [`${RAIZ}/foto`, `${RAIZ}/conferir-fotos`, `${RAIZ}/apagar-foto`];
const PORTAO = [`${RAIZ}/gate`, `${RAIZ}/mostrar-pai`];

/** A family the store does not have: the main product and two variations, the queues open. */
function familiaNova(): RigEnviarLi {
  return montarEnviarLi({
    passos: PASSOS_COM_FOTOS_LI,
    filas: 'abertas',
    familia: { semVinculos: true, segundoFilho: {}, raiz: PRECO_DA_RAIZ_ENVIAR_LI },
  });
}

/**
 * Every task still queued, and the steps the job named, in order, a step named again listed once:
 * `primeiro`, then each step the job queued while it ran.
 */
async function passosAteOFim(rig: RigEnviarLi, primeiro: string): Promise<string[]> {
  const passos = [primeiro];
  while (rig.pendentes() > 0) {
    await rig.rodarProxima();
    const { estado, passo } = rig.lido();
    const nome = passo === null ? null : `${passo.produtoId}/${passo.etapa}`;
    if (estado === E.executando && nome !== null && passos.at(-1) !== nome) passos.push(nome);
  }
  return passos;
}

/** A click on Enviar (`mostrar`: its "Mostrar na loja") and every task it queues. */
async function publicar(rig: RigEnviarLi, mostrar: boolean): Promise<string[]> {
  await rig.iniciarEnviar({ mostrar });
  // An Enviar's first step, run by its `seq` 0 task.
  return passosAteOFim(rig, `${RAIZ}/${ETAPA_ANUNCIO_LI.conferirCadastro}`);
}

/** A click on Enviar with Mostrar, run until the main product's `etapa` waits. */
async function ateORaiz(rig: RigEnviarLi, etapa: EtapaAnuncioLi): Promise<void> {
  await rig.iniciarEnviar({ mostrar: true });
  await ateOPassoLi(rig, RAIZ, etapa);
}

const naLoja = (rig: RigEnviarLi, id: number): DocData => {
  const d = rig.p.estado.produtos.get(id);
  if (d === undefined) throw new Error(`a loja não tem ${String(id)}`);
  return d;
};
const ativos = (rig: RigEnviarLi) => [ID_RAIZ, ID_1, ID_2].map((id) => naLoja(rig, id).ativo);
const publicado = (rig: RigEnviarLi) => rig.db.ler(`produtos/${RAIZ}`)?.publicado;
const vinculoAtivo = (rig: RigEnviarLi, produtoId: string, id: number) =>
  rig.db.ler(`produtos/${produtoId}/produtolojaintegrada/${String(id)}`)?.ativo;
const PUBLICACAO = (id: string) => [`${id}/criar`, `${id}/preco`, `${id}/estoque`, `${id}/mostrar`];

describe('a whole family created by one Enviar', () => {
  it('Mostrar marked ⇒ each variation created, priced, stocked and shown, then the gate shows the main product; published', async () => {
    const rig = familiaNova();
    expect(await publicar(rig, true)).toEqual([
      `${RAIZ}/conferir-cadastro`,
      `${RAIZ}/criar`,
      ...PUBLICACAO(FILHO),
      ...PUBLICACAO(FILHO_2),
      ...FOTOS,
      ...PORTAO,
    ]);
    expect(ativos(rig)).toEqual([true, true, true]);
    expect(
      [ID_1, ID_2].map((id) => [naLoja(rig, id).preco_cheio, rig.p.estado.estoque.get(id)]),
    ).toEqual([
      [50, expect.objectContaining({ gerenciado: true, quantidade: 3 })],
      [50, expect.objectContaining({ gerenciado: true, quantidade: 3 })],
    ]);
    lidoComo(rig, {
      estado: E.concluido,
      ocultos: {},
      emEscrita: {},
      problemas: [],
    });
    expect(publicado(rig)).toBe(true);
    expect([
      vinculoAtivo(rig, RAIZ, ID_RAIZ),
      vinculoAtivo(rig, FILHO, ID_1),
      vinculoAtivo(rig, FILHO_2, ID_2),
    ]).toEqual([true, true, true]);
    expect(rig.registroDosPosts.map((p) => p.corpo.sku)).toEqual(['SKU-A', 'SKU-A-1', 'SKU-A-2']);
    expect(rig.registroDosPuts.map((p) => p.caminho)).toEqual([
      `/v1/produto_preco/${String(ID_1)}`,
      `/v1/produto_estoque/${String(ID_1)}`,
      `/v1/produto/${String(ID_1)}`,
      `/v1/produto_preco/${String(ID_2)}`,
      `/v1/produto_estoque/${String(ID_2)}`,
      `/v1/produto/${String(ID_2)}`,
      PUT_RAIZ,
    ]);
    expect([rig.filaPreco.chamadas, rig.filaEstoque.chamadas]).toEqual([[], []]);
    conferir(rig);
  });

  it('Mostrar unmarked ⇒ both variations shown, the main product left hidden and in `ocultos`; no gate, not published', async () => {
    const rig = familiaNova();
    const antes = publicado(rig);
    expect((await publicar(rig, false)).slice(-3)).toEqual(FOTOS);
    expect(ativos(rig)).toEqual([false, true, true]);
    lidoComo(rig, { estado: E.concluido, ocultos: { [RAIZ]: ID_RAIZ } });
    expect(publicado(rig)).toEqual(antes);
    conferir(rig);
  });

  it('`prod-filho-2` with no ERP stock ⇒ its stock goes with zero, ONE zero note names it', async () => {
    const rig = familiaNova();
    const registro = makeEstoqueUid(FILHO_2, DEPOSITO_ENVIAR_LI);
    await estoqueCollection.docRef(asDb(rig.db), { produtoId: FILHO_2 }, registro).delete();
    await publicar(rig, true);
    expect(rig.p.estado.estoque.get(ID_2)).toMatchObject({ gerenciado: true, quantidade: 0 });
    expect(rig.lido().avisos.filter((n) => n.codigo === N.novasComZero)).toEqual([
      expect.objectContaining({ itens: ['SKU-A-2'] }),
    ]);
    lidoComo(rig, { estado: E.concluido, ocultos: {} });
    conferir(rig);
  });

  it('a second Enviar ⇒ no POST, no direct run, no show: each member’s edit, the queue tasks of both variations', async () => {
    const rig = familiaNova();
    await publicar(rig, true);
    const puts = rig.registroDosPuts.length;
    expect(await publicar(rig, true)).toEqual([
      `${RAIZ}/conferir-cadastro`,
      `${RAIZ}/corpo`,
      `${FILHO}/corpo`,
      `${FILHO_2}/corpo`,
    ]);
    expect(rig.registroDosPosts).toHaveLength(3);
    expect(rig.registroDosPuts.slice(puts)).toEqual([]);
    const tarefas = (c: readonly { readonly payload: Record<string, unknown> }[]) =>
      c.map((t) => [t.payload.produtoId, t.payload.origem]);
    expect(tarefas(rig.filaPreco.chamadas)).toEqual([
      [FILHO, 'manual'],
      [FILHO_2, 'manual'],
    ]);
    expect(tarefas(rig.filaEstoque.chamadas)).toEqual([
      [FILHO, 'publicacao'],
      [FILHO_2, 'publicacao'],
    ]);
    lidoComo(rig, { estado: E.concluido });
    conferir(rig);
  });

  it('after a run with Mostrar unmarked, an Enviar with it ⇒ the gate shows the main product; published', async () => {
    const rig = familiaNova();
    await publicar(rig, false);
    expect((await publicar(rig, true)).slice(-2)).toEqual(PORTAO);
    expect(ativos(rig)).toEqual([true, true, true]);
    expect(publicado(rig)).toBe(true);
    lidoComo(rig, { estado: E.concluido, ocultos: {} });
    expect(rig.registroDosPosts).toHaveLength(3);
    conferir(rig);
  });
});

describe('the gate under an Enviar', () => {
  it('the store’s variation list changed before the show ⇒ the gate again, then ONE show of the main product', async () => {
    const rig = familiaNova();
    await ateORaiz(rig, ETAPA_ANUNCIO_LI.mostrarPai);
    const pai = naLoja(rig, ID_RAIZ);
    pai.filhos = [...(Array.isArray(pai.filhos) ? pai.filhos : []), uriProdutoLi(999)];
    expect(await passosAteOFim(rig, `${RAIZ}/mostrar-pai`)).toEqual([
      `${RAIZ}/mostrar-pai`,
      `${RAIZ}/gate`,
      `${RAIZ}/conferir-filho`,
      `${RAIZ}/mostrar-pai`,
    ]);
    expect(rig.p.enviados('PUT', PUT_RAIZ)).toHaveLength(1);
    lidoComo(rig, { estado: E.concluido, ocultos: {} });
    conferir(rig);
  });

  it('the main product shown by someone before the gate ⇒ no PUT of it: mirrored, published, out of `ocultos`', async () => {
    const rig = familiaNova();
    await ateORaiz(rig, ETAPA_ANUNCIO_LI.gate);
    naLoja(rig, ID_RAIZ).ativo = true;
    await rig.rodarTudo();
    expect(rig.p.enviados('PUT', PUT_RAIZ)).toEqual([]);
    expect(vinculoAtivo(rig, RAIZ, ID_RAIZ)).toBe(true);
    expect(publicado(rig)).toBe(true);
    lidoComo(rig, { estado: E.concluido, ocultos: {} });
    conferir(rig);
  });

  it('a new variation refused at its show ⇒ the job ends there; the main product stays hidden and unpublished', async () => {
    const rig = familiaNova();
    const show = `/v1/produto/${String(ID_2)}`;
    rig.p.fila.push((r) =>
      r.metodo === 'PUT' && r.caminho === show ? respostaJson(400, {}) : null,
    );
    const passos = await publicar(rig, true);
    expect(passos).not.toContain(`${RAIZ}/gate`);
    expect(ativos(rig)).toEqual([false, true, false]);
    expect(publicado(rig)).toBeUndefined();
    lidoComo(rig, {
      estado: E.erro,
      codigo: C.recusadoPelaLoja,
      ocultos: { [RAIZ]: ID_RAIZ, [FILHO_2]: ID_2 },
      problemas: [],
    });
    conferir(rig);
  });

  it.each([
    ['⇒ `simulado`, its note naming the main product', {}, { estado: E.simulado }],
    [
      'NEAR-MISS and a variation in the store’s trash ⇒ `com-problemas`',
      { removido: true },
      { estado: E.erro, codigo: C.comProblemas },
    ],
  ])(
    'a listing dry run, with Mostrar, over a main product an earlier run left hidden %s; nothing sent',
    async (_, filho2, fim) => {
      const rig = familiaNova();
      await publicar(rig, false);
      Object.assign(naLoja(rig, ID_2), filho2);
      rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
      const puts = rig.registroDosPuts.length;
      expect((await publicar(rig, true)).slice(-2)).toEqual(PORTAO);
      expect(rig.registroDosPuts.slice(puts)).toEqual([]);
      lidoComo(rig, fim);
      expect(rig.lido().avisos.filter((n) => n.codigo === N.simulacao)).toEqual(
        fim.estado === E.simulado ? [expect.objectContaining({ itens: ['SKU-A'] })] : [],
      );
      expect(naLoja(rig, ID_RAIZ).ativo).toBe(false);
      conferir(rig);
    },
  );

  it('a listing dry run, with Mostrar, over a main product an earlier run left hidden and someone showed since ⇒ `simulado`: not marked published, still in `ocultos`; the next Enviar marks it', async () => {
    const rig = familiaNova();
    await publicar(rig, false);
    naLoja(rig, ID_RAIZ).ativo = true;
    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
    const puts = rig.registroDosPuts.length;
    expect((await publicar(rig, true)).slice(-2)).toEqual(PORTAO);
    expect(rig.registroDosPuts.slice(puts)).toEqual([]);
    lidoComo(rig, { estado: E.simulado, ocultos: { [RAIZ]: ID_RAIZ } });
    expect(rig.lido().avisos.filter((n) => n.codigo === N.simulacao)).toEqual([
      expect.objectContaining({ itens: ['SKU-A'] }),
    ]);
    expect(publicado(rig)).toBeUndefined();
    conferir(rig);

    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.on;
    expect((await publicar(rig, true)).slice(-2)).toEqual(PORTAO);
    expect(rig.registroDosPuts.slice(puts)).toEqual([]);
    lidoComo(rig, { estado: E.concluido, ocultos: {} });
    expect(publicado(rig)).toBe(true);
    conferir(rig);
  });

  it('the main product flagged `destaque` in the panel before its show ⇒ its link mirrors the card it read back', async () => {
    const rig = familiaNova();
    await ateORaiz(rig, ETAPA_ANUNCIO_LI.mostrarPai);
    naLoja(rig, ID_RAIZ).destaque = true;
    await rig.rodarTudo();
    expect(rig.lido().estado).toBe(E.concluido);
    expect(rig.db.ler(`produtos/${RAIZ}/produtolojaintegrada/${String(ID_RAIZ)}`)?.destaque).toBe(
      true,
    );
  });

  it('the publish mark failing once (transient) ⇒ the task retries; the retry ends `concluido`, published, ONE show PUT', async () => {
    const rig = familiaNova();
    await ateORaiz(rig, ETAPA_ANUNCIO_LI.mostrarPai);
    rig.db.falharEscrita(`produtos/${RAIZ}`, grpc(14, 'UNAVAILABLE'));
    expect(desfechoStatusLi(await rig.rodarProxima())).toBe('lancou');
    rig.db.falharEscrita(`produtos/${RAIZ}`, null);
    await rig.rodarTudo();
    expect(rig.p.enviados('PUT', PUT_RAIZ)).toHaveLength(1);
    expect(publicado(rig)).toBe(true);
    lidoComo(rig, { estado: E.concluido, ocultos: {} });
    conferir(rig);
  });

  it('the produto changed between the mark’s read and its write ⇒ ONE warning, not marked; the job `concluido`', async () => {
    const rig = familiaNova();
    const avisos = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await ateORaiz(rig, ETAPA_ANUNCIO_LI.mostrarPai);
    const antes = publicado(rig);
    rig.db.antesDaProximaEscrita(`produtos/${RAIZ}`, () => {
      rig.db.seed(`produtos/${RAIZ}`, { ...rig.db.ler(`produtos/${RAIZ}`), nome: 'Outro nome' });
    });
    await rig.rodarTudo();
    expect(avisos).toHaveBeenCalledTimes(1);
    expect(publicado(rig)).toEqual(antes);
    lidoComo(rig, { estado: E.concluido, ocultos: {} });
    conferir(rig);
  });
});

describe('an Enviar over a product paused before its first publish ended', () => {
  /** A first publish a Pausar took over right before the gate: nothing on sale, `pausado` stored. */
  async function pausadoNoMeio(): Promise<RigEnviarLi> {
    const rig = familiaNova();
    await ateORaiz(rig, ETAPA_ANUNCIO_LI.gate);
    expect((await rig.iniciar(ACAO_ANUNCIO_LI.pausar)).kind).toBe('iniciado');
    await rig.rodarTudo();
    lidoComo(rig, { estado: E.concluido, pausado: true, ocultos: { [RAIZ]: ID_RAIZ } });
    return rig;
  }

  it('Mostrar marked ⇒ the main product shown, and `pausado: false`', async () => {
    const rig = await pausadoNoMeio();
    expect((await publicar(rig, true)).slice(-2)).toEqual(PORTAO);
    expect(naLoja(rig, ID_RAIZ).ativo).toBe(true);
    lidoComo(rig, { estado: E.concluido, pausado: false, ocultos: {} });
    conferir(rig);
  });

  it('shown, the run ending `com-problemas` ⇒ `pausado: false` too', async () => {
    const rig = await pausadoNoMeio();
    naLoja(rig, ID_2).removido = true;
    await publicar(rig, true);
    expect(naLoja(rig, ID_RAIZ).ativo).toBe(true);
    lidoComo(rig, { estado: E.erro, codigo: C.comProblemas, pausado: false, ocultos: {} });
    conferir(rig);
  });

  it('shown, the run ending `simulado` for a step before the valve opened ⇒ `pausado: false` too', async () => {
    const rig = await pausadoNoMeio();
    rig.db.seed(`produtos/${RAIZ}`, { ...rig.db.ler(`produtos/${RAIZ}`), nome: 'Outro nome' });
    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
    await ateORaiz(rig, ETAPA_ANUNCIO_LI.gate);
    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.on;
    await rig.rodarTudo();
    expect(naLoja(rig, ID_RAIZ).ativo).toBe(true);
    lidoComo(rig, { estado: E.simulado, pausado: false, ocultos: {} });
    conferir(rig);
  });

  it('NEAR-MISS: Mostrar unmarked ⇒ the main product stays hidden and `pausado: true`', async () => {
    const rig = await pausadoNoMeio();
    await publicar(rig, false);
    expect(naLoja(rig, ID_RAIZ).ativo).toBe(false);
    lidoComo(rig, { acao: ACAO_ANUNCIO_LI.enviar, estado: E.concluido, pausado: true });
    conferir(rig);
  });

  it.each([
    ['still hidden in the store', false],
    ['shown by someone since', true],
  ])('NEAR-MISS: a listing dry run, Mostrar marked, %s ⇒ `pausado: true`', async (_, ativo) => {
    const rig = await pausadoNoMeio();
    naLoja(rig, ID_RAIZ).ativo = ativo;
    rig.ambiente[VALVULA_ENV_LI.anuncio] = MODO_LI.dryRun;
    expect((await publicar(rig, true)).slice(-2)).toEqual(PORTAO);
    lidoComo(rig, { acao: ACAO_ANUNCIO_LI.enviar, estado: E.simulado, pausado: true });
    conferir(rig);
  });
});

describe('a show delivered twice', () => {
  const CREDENCIAL = caminhoCredencial(CONTA_ENVIAR_LI);

  /**
   * `membro`'s `etapa` task delivered twice: the first dispatch sends its show PUT and is held before
   * its read-back; the duplicate runs while it waits; then the first one finishes. The duplicate's
   * answer.
   */
  async function duplicadaDuranteOShow(
    rig: RigEnviarLi,
    membro: string,
    etapa: EtapaAnuncioLi,
  ): Promise<string> {
    await ateOPassoLi(rig, membro, etapa);
    rig.duplicarProxima();
    const porta: { abrir?: () => void } = {};
    let armado = false;
    rig.p.fila.unshift((r) => {
      if (!armado && r.metodo === 'PUT') {
        armado = true;
        rig.db.antesDaProximaLeitura(
          CREDENCIAL,
          () => new Promise<void>((ok) => (porta.abrir = ok)),
        );
      }
      return null;
    });
    const primeira = rig.rodarProxima();
    for (let i = 0; i < 3000 && porta.abrir === undefined; i++) {
      await new Promise((ok) => setTimeout(ok, 0));
    }
    expect(porta.abrir).toBeDefined();
    const segunda = desfechoStatusLi(await rig.rodarProxima());
    porta.abrir?.();
    await primeira;
    return segunda;
  }

  it('a variation’s ⇒ the next run of the step finds it out of `ocultos`, calls nothing and goes on: `concluido`, one show', async () => {
    const rig = familiaNova();
    await rig.iniciarEnviar({ mostrar: true });
    expect(await duplicadaDuranteOShow(rig, FILHO, ETAPA_ANUNCIO_LI.mostrar)).toBe('pausa');
    expect(rig.lido().passo).toMatchObject({ produtoId: FILHO, etapa: ETAPA_ANUNCIO_LI.mostrar });
    expect(rig.lido().ocultos).not.toHaveProperty(FILHO);
    const antes = rig.p.chamadas().length;
    await rig.rodarProxima();
    expect(rig.p.chamadas().slice(antes)).toEqual([]);
    await rig.rodarTudo();
    lidoComo(rig, { estado: E.concluido, ocultos: {}, emEscrita: {}, problemas: [] });
    expect(rig.p.enviados('PUT', `/v1/produto/${String(ID_1)}`)).toHaveLength(1);
    expect(rig.registroDosPosts).toHaveLength(3);
    expect(ativos(rig)).toEqual([true, true, true]);
    expect(publicado(rig)).toBe(true);
    conferir(rig);
  });

  it('the main product’s ⇒ the next run of the step reads it by its link, finds it shown and ends `concluido` with one show', async () => {
    const rig = familiaNova();
    await rig.iniciarEnviar({ mostrar: true });
    expect(await duplicadaDuranteOShow(rig, RAIZ, ETAPA_ANUNCIO_LI.mostrarPai)).toBe('pausa');
    expect(rig.lido().ocultos).toEqual({});
    await rig.rodarTudo();
    lidoComo(rig, { estado: E.concluido, ocultos: {}, emEscrita: {}, problemas: [] });
    expect(rig.p.enviados('PUT', PUT_RAIZ)).toHaveLength(1);
    expect(rig.registroDosPosts).toHaveLength(3);
    expect(ativos(rig)).toEqual([true, true, true]);
    expect(publicado(rig)).toBe(true);
    conferir(rig);
  });
});

describe('a Pausar takes over a running Enviar at each new step', () => {
  const E2 = ETAPA_ANUNCIO_LI;

  /**
   * Run the Enviar until it waits at `produtoId`'s `etapa`, start a Pausar, run every task; each of
   * the Enviar's tasks after the takeover as `desfecho calls`, and every PUT after it.
   */
  async function tomada(rig: RigEnviarLi, produtoId: string, etapa: EtapaAnuncioLi) {
    await ateOPassoLi(rig, produtoId, etapa);
    const { execucao } = rig.lido();
    const puts = rig.registroDosPuts.length;
    expect((await rig.iniciar(ACAO_ANUNCIO_LI.pausar)).kind).toBe('iniciado');
    const doEnviar: string[] = [];
    while (rig.pendentes() > 0) {
      const antes = rig.p.chamadas().length;
      const r = await rig.rodarProxima();
      const t = r.tarefa as { readonly execucao?: unknown };
      if (t.execucao === execucao) {
        doEnviar.push(`${desfechoStatusLi(r)} ${String(rig.p.chamadas().length - antes)}`);
      }
    }
    return { doEnviar, puts: rig.registroDosPuts.slice(puts) };
  }

  /** What every takeover leaves: the Enviar stopped at zero calls, nothing priced, stocked or shown. */
  function tomadaLimpa(rig: RigEnviarLi, t: Awaited<ReturnType<typeof tomada>>): void {
    expect(t.doEnviar).toEqual(['outra-execucao 0']);
    expect(t.puts.filter((p) => /\/produto_(preco|estoque)\//.test(p.caminho))).toEqual([]);
    expect(t.puts.filter((p) => p.corpo.ativo === true)).toEqual([]);
    lidoComo(rig, { acao: ACAO_ANUNCIO_LI.pausar, estado: E.concluido });
    conferir(rig);
  }

  it.each([
    ['a variation’s create and its price', FILHO, E2.preco],
    ['its price and its stock', FILHO, E2.estoque],
    ['its stock and its show', FILHO, E2.mostrar],
    ['its show and the next variation’s create', FILHO_2, E2.criar],
    ['the last variation’s show and the photos', RAIZ, E2.foto],
    ['the photos and the gate', RAIZ, E2.gate],
    ['the gate and the show of the main product', RAIZ, E2.mostrarPai],
  ] as const)(
    'between %s ⇒ the Enviar stops at zero calls; the Pausar ends',
    async (_, produtoId, etapa) => {
      const rig = familiaNova();
      await rig.iniciarEnviar({ mostrar: true });
      const t = await tomada(rig, produtoId, etapa);
      tomadaLimpa(rig, t);
      expect(naLoja(rig, ID_RAIZ).ativo).toBe(false);
    },
  );

  it('between a hidden variation’s `corpo` and its price ⇒ the Enviar stops at zero calls; the Pausar ends', async () => {
    const rig = await comOcultoAnterior();
    tomadaLimpa(rig, await tomada(rig, FILHO, E2.preco));
    expect(rig.registroDosPuts.filter((p) => p.membro === FILHO)).toEqual([]);
  });

  it('a new Enviar after a takeover between the price and the stock ⇒ the variation finished as a hidden one: no second price PUT, ONE POST per SKU', async () => {
    const rig = familiaNova();
    await rig.iniciarEnviar({ mostrar: true });
    tomadaLimpa(rig, await tomada(rig, FILHO, E2.estoque));
    const precoDoFilho = `/v1/produto_preco/${String(ID_1)}`;
    expect(rig.p.enviados('PUT', precoDoFilho)).toHaveLength(1);
    expect(rig.lido().ocultos).toMatchObject({ [FILHO]: ID_1 });
    await rig.iniciarEnviar({ mostrar: true });
    await ateOPassoLi(rig, FILHO, E2.corpo);
    const antes = rig.p.chamadas().length;
    await rig.rodarProxima();
    expect(rig.p.chamadas().slice(antes)).toEqual([`GET /v1/produto/${String(ID_1)}/`]);
    await passosAteOFim(rig, `${FILHO}/corpo`);
    expect(rig.p.enviados('PUT', precoDoFilho)).toHaveLength(1);
    expect(rig.registroDosPuts.filter((p) => p.membro === FILHO).map((p) => p.etapa)).toEqual([
      E2.preco,
      E2.estoque,
      E2.mostrar,
    ]);
    expect(rig.registroDosPosts.map((p) => p.corpo.sku)).toEqual(['SKU-A', 'SKU-A-1', 'SKU-A-2']);
    expect(ativos(rig)).toEqual([true, true, true]);
    lidoComo(rig, { estado: E.concluido, ocultos: {} });
    conferir(rig);
  });
});

describe('what each publish step costs', () => {
  // Every dispatch runs the real engine's waits on the rig's clock; CI runs it several times slower.
  it(
    'a whole family with Mostrar: each price, stock, show and main-product show fits PIOR_PASSO_ANUNCIO_LI_MS',
    { timeout: 30_000 },
    async () => {
      const rig = montarEnviarLi({
        passos: PASSOS_COM_FOTOS_LI,
        filas: 'abertas',
        cronometrado: true,
        familia: { semVinculos: true, segundoFilho: {}, raiz: PRECO_DA_RAIZ_ENVIAR_LI },
      });
      await rig.iniciarEnviar({ mostrar: true });
      const medidos = new Map<string, number[]>();
      while (rig.pendentes() > 0) {
        const { passo, seq } = rig.lido();
        const r = await rig.rodarProxima();
        if (passo !== null && seq > 0)
          medidos.set(passo.etapa, [...(medidos.get(passo.etapa) ?? []), r.decorridoMs]);
      }
      lidoComo(rig, { estado: E.concluido });
      const etapas = [
        ETAPA_ANUNCIO_LI.preco,
        ETAPA_ANUNCIO_LI.estoque,
        ETAPA_ANUNCIO_LI.mostrar,
        ETAPA_ANUNCIO_LI.mostrarPai,
      ];
      for (const etapa of etapas) {
        const ms = medidos.get(etapa) ?? [];
        expect(ms.length, etapa).toBeGreaterThan(0);
        expect(
          ms.every((m) => m > 0 && m <= PIOR_PASSO_ANUNCIO_LI_MS),
          `${etapa}: ${ms.join(', ')}`,
        ).toBe(true);
      }
      conferir(rig);
    },
  );
});
