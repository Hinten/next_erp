/**
 * The steps of a Pausar and a Reativar (master plan step 11), each through a click: the start core,
 * then the REAL dispatch with the production table, over the fake Firestore and the fake listing
 * store. Every row ends by checking what every pause and resume keeps (`invariantes`). Invented
 * values only; the global `fetch` throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { liProdutoCompletoDetalheSchema } from '@delfrance/integrations-loja-integrada';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  CODIGO_RECUSA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  SEVERIDADE_AVISO,
} from '@delfrance/schemas';

import { chaveReconexao } from '../avisos/avisos';
import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { MODO_LI } from '../core/valvulas';
import { type DocData, asDb } from '../testing/fakeDb';
import { AGORA_MS, caminhoAviso, caminhoCredencial, seedConta } from '../testing/fixtures';
import {
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  detalheFilhoDaLojaLi,
  edicaoDoPaiLi,
  gravarProdutoApagandoLi,
  gravarProdutoInteiroLi,
  paiNaLojaLi,
} from '../testing/lojaAnuncioLi';
import { naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import { uriProdutoLi } from '../testing/produtosLi';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import {
  type RigStatusLi,
  type RodadaStatusLi,
  desfechoStatusLi,
  montarStatusLi,
  ocultoStatusLi,
} from '../testing/rigStatusLi';
import { CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI } from '../produtos/envioManualLi';
import { PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS } from './estadoAnuncio';
import { impressaoDoCorpoLi } from './freio';
import { PIOR_PASSO_ANUNCIO_LI_MS } from './passosStatus';

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', () => {
    throw new Error('passosStatus.test: o fetch global não pode ser chamado');
  });
});
afterEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  vi.unstubAllGlobals();
});

const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
const DETALHE = '/v1/produto/500/';
const PUT = '/v1/produto/500';
const PRECOS = '/v1/produto_preco/set/';
const FILHO = 'prod-filho-1';
const E = ESTADO_ANUNCIO_LI;
const ETAPA = ETAPA_ANUNCIO_LI;
const { pausar, reativar } = ACAO_ANUNCIO_LI;
const N = CODIGO_NOTA_ANUNCIO_LI;

/** Every store call and every wait at its whole length. */
const CRONOMETRADO = { cronometrado: true } as const;

/** A Pausar click and every task it queues. */
async function pausarTudo(rig: RigStatusLi): Promise<RodadaStatusLi[]> {
  expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
  return rig.rodarTudo();
}

const desfechos = (rodadas: readonly RodadaStatusLi[]) => rodadas.map(desfechoStatusLi);
const codigosDasNotas = (rig: RigStatusLi) => rig.lido().avisos.map((a) => a.codigo);
const avisoAberto = (rig: RigStatusLi) => {
  const aviso = rig.db.ler(rig.caminhos.avisoStatus);
  return aviso !== undefined && (aviso.resolvidoEm ?? null) === null;
};

/** The root's link for the conta, deleted. */
const apagarLinkDaRaiz = (rig: RigStatusLi) =>
  produtoLojaIntegradaLinkCollection.docRef(asDb(rig.db), { produtoId: RAIZ }, 'link-500').delete();

/** A store that keeps every value of a product PUT but `ativo`. */
const ignoraAtivo = (corpo: DocData, detalhe: DocData, estoque: DocData | undefined) =>
  gravarProdutoInteiroLi({ ...corpo, ativo: detalhe.ativo }, detalhe, estoque);

/** A Pausar job that ended an hour ago, with `over` on top. */
function docAnterior(over: DocData): DocData {
  return {
    contaId: CONTA,
    produtoId: RAIZ,
    acao: 'pausar',
    estado: 'erro',
    execucao: 'exec-0',
    seq: 0,
    pausas: 0,
    atualizadoEm: AGORA_MS - 3_600_000,
    ...over,
  };
}

/** {@link docAnterior} with a fingerprint left on the root. */
const docComEntrada = (entrada: DocData) => docAnterior({ emEscrita: { [RAIZ]: entrada } });

const RESUMO = { ecoados: {}, enviados: {}, tinhaPreco: false, estoqueGerenciado: false };

/* ------------------------------ happy and simple ------------------------------ */

describe('Pausar — happy and simple', () => {
  it('linked and visible ⇒ ONE GET, ONE PUT repeating every store value with `ativo: false`, ONE read-back ⇒ `concluido`', async () => {
    const rig = montarStatusLi();
    const antes = structuredClone(rig.paiNaLoja());
    expect(desfechos(await pausarTudo(rig))).toEqual(['fim']);
    expect(rig.p.chamadas()).toEqual([`GET ${DETALHE}`, `PUT ${PUT}`, `GET ${DETALHE}`]);
    // The store replaces a product with the body (anything left out would be emptied) and keeps
    // the weight as text.
    expect(rig.paiNaLoja()).toEqual({ ...antes, ativo: false, peso: '0.2' });
    expect(rig.corpoDosPuts()[0]).toMatchObject({ ativo: false, sku: 'SKU-A' });
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      pausado: true,
      codigo: null,
      avisos: [],
    });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.registroDosPuts[0]?.reserva).toMatchObject({ idLi: ID_PAI_ANUNCIO_LI, vezes: 0 });
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    ['already hidden', (rig: RigStatusLi) => void Object.assign(rig.paiNaLoja(), { ativo: false })],
    ['gone from the store (404)', (rig: RigStatusLi) => void rig.p.estado.produtos.delete(500)],
    ['in the trash', (rig: RigStatusLi) => void Object.assign(rig.paiNaLoja(), { removido: true })],
    [
      'blocked and already hidden',
      (rig: RigStatusLi) => void Object.assign(rig.paiNaLoja(), { bloqueado: true, ativo: false }),
    ],
    [
      'in the trash and blocked (the trash read first)',
      (rig: RigStatusLi) =>
        void Object.assign(rig.paiNaLoja(), { removido: true, bloqueado: true }),
    ],
  ])('%s ⇒ `concluido`, `pausado`, the note, zero PUT', async (_caso, preparar) => {
    const rig = montarStatusLi();
    preparar(rig);
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().avisos).toMatchObject([{ codigo: N.jaForaDaLoja, caso: pausar }]);
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('no store id while our create for the root may exist ⇒ `concluido`, the note, ZERO calls, no credential read', async () => {
    const rig = montarStatusLi();
    await apagarLinkDaRaiz(rig);
    rig.db.seed(rig.caminhos.doc, {
      contaId: CONTA,
      produtoId: RAIZ,
      acao: 'enviar',
      estado: 'executando',
      execucao: 'exec-0',
      seq: 1,
      pausas: 0,
      despacho: 'despacho-0',
      passo: { produtoId: RAIZ, etapa: 'criar', pausas: 0 },
      intencao: {
        produtoId: RAIZ,
        sku: 'SKU-A',
        execucao: 'exec-0',
        despacho: 'despacho-0',
        em: AGORA_MS - 60_000,
      },
      atualizadoEm: AGORA_MS - 60_000,
    });
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(codigosDasNotas(rig)).toEqual([N.jaForaDaLoja]);
    expect(rig.metodos()).toEqual([]);
    expect(rig.db.leituras).not.toContain(caminhoCredencial(CONTA));
    expect(rig.invariantes()).toEqual([]);
  });

  it.each(['documents/integracao/conta-1', 'integracao/conta-1'])(
    'the root’s link in the stored conta-ref form %s ⇒ the same store id, ONE PUT',
    async (ref) => {
      const rig = montarStatusLi();
      seedLinkFilho(rig.db, RAIZ, 'link-500', CONTA, ID_PAI_ANUNCIO_LI, {
        contaLojaIntegrada: ref,
        paiProdutoIntegradaId: null,
      });
      await pausarTudo(rig);
      expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
      expect(rig.lido().membros).toMatchObject([{ produtoId: RAIZ, idLi: ID_PAI_ANUNCIO_LI }]);
      expect(rig.puts()).toHaveLength(1);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it('⚠️ NEAR-MISS: only another conta’s link to the same store id ⇒ `nao-vinculado`, zero calls', async () => {
    const rig = montarStatusLi();
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    seedLinkFilho(rig.db, RAIZ, 'link-500', 'conta-2', ID_PAI_ANUNCIO_LI, {
      paiProdutoIntegradaId: null,
    });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.conferencia });
    expect(rig.lido().problemas).toMatchObject([{ produtoId: RAIZ, codigo: 'nao-vinculado' }]);
    expect(rig.lido().membros).toMatchObject([{ produtoId: RAIZ, idLi: null }]);
    expect(rig.metodos()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('neighbour: the link removed after the start, no create of ours ⇒ `erro conferencia` with `nao-vinculado`, never "already out"', async () => {
    const rig = montarStatusLi();
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    await apagarLinkDaRaiz(rig);
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.conferencia });
    expect(rig.lido().problemas).toMatchObject([{ produtoId: RAIZ, codigo: 'nao-vinculado' }]);
    expect(codigosDasNotas(rig)).toEqual([]);
    expect(rig.metodos()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    ['the valve in dry-run', { valvula: MODO_LI.dryRun }],
    ['outside the canary', { canario: `${CONTA}:erp:prod-outro` }],
  ])('%s ⇒ `simulado`, the note, no PUT, `pausado` unchanged', async (_caso, o) => {
    const rig = montarStatusLi(o);
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, pausado: false });
    expect(rig.lido().avisos).toMatchObject([{ codigo: N.simulacao, caso: pausar }]);
    expect(rig.metodos()).toEqual(['GET']);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a root id outside the family grammar ⇒ `falha-interna`, ONE ERROR line, no PUT', async () => {
    const rig = montarStatusLi({ raiz: 'prod pai' });
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.falhaInterna });
    expect(rig.logger.error).toHaveBeenCalledTimes(1);
    expect(rig.logger.error).toHaveBeenCalledWith('[loja-integrada/anuncio] alvo-invalido', {
      contaId: CONTA,
      produtoId: 'prod pai',
    });
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('⚠️ NEAR-MISS: a store `ativo` that is null is not "already hidden" ⇒ ONE PUT with `ativo: false`, `concluido`', async () => {
    const rig = montarStatusLi({ pai: { ativo: null } });
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().avisos).toEqual([]);
    expect(rig.corpoDosPuts()).toMatchObject([{ ativo: false }]);
    expect(rig.paiNaLoja().ativo).toBe(false);
    expect(rig.invariantes()).toEqual([]);
  });
});

/* ---------------------------------- failures ---------------------------------- */

describe('Pausar — failures', () => {
  it('a PUT refused with 403 while the reads go on ⇒ `recusado-pela-loja`, not parked, the sentence says it may still be on sale', async () => {
    const rig = montarStatusLi({ loja: { putProduto: { uma: [{ status: 403, chegou: false }] } } });
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja,
    });
    expect(rig.lido().mensagem).toContain('(erro 403)');
    expect(rig.lido().mensagem).toContain('O produto ainda pode estar à venda.');
    expect(rig.db.ler(caminhoCredencial(CONTA))?.reconexaoPendente).toBeNull();
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    ['its name', 'Loja conta-1', 'Loja conta-1'],
    ['its id when it has no name', '', CONTA],
  ])(
    'a PUT refused with 401 and a confirming read refused too ⇒ parked, `erro credencial`, aviso raised; the reconnect aviso names the conta by %s',
    async (_caso, nome, loja) => {
      const rig = montarStatusLi();
      seedConta(rig.db, CONTA, { nome });
      rig.p.fila.push(
        naProxima(PUT, 'PUT', () => respostaJson(401, {})),
        naProxima(DETALHE, 'GET', () => respostaJson(401, {})),
      );
      await pausarTudo(rig);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.credencial });
      expect(rig.db.ler(caminhoCredencial(CONTA))?.reconexaoPendente).toMatchObject({
        status: 401,
      });
      expect(rig.db.ler(rig.caminhos.avisoStatus)).toMatchObject({
        motivo: CODIGO_ANUNCIO_LI.credencial,
      });
      const reconexao = rig.db.ler(caminhoAviso(chaveReconexao(CONTA)));
      expect(reconexao?.params).toEqual({ loja, status: 401 });
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it('a deciding GET answered 429 ⇒ a look, no queue attempt spent; the next dispatch PUTs once', async () => {
    const rig = montarStatusLi();
    rig.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(429, {})));
    const rodadas = await pausarTudo(rig);
    expect(desfechos(rodadas)).toEqual(['pausa', 'fim']);
    expect(rodadas.map((r) => r.tentativa)).toEqual([0, 0]);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    ['answered 503', { status: 503, chegou: true }],
    ['cut after it landed', { perdida: true, chegou: true }],
  ] as const)(
    'a PUT %s ⇒ rethrown; the retry finds the fingerprint confirmed ⇒ `concluido`, ONE PUT',
    async (_caso, resposta) => {
      const rig = montarStatusLi({ loja: { putProduto: { uma: [resposta] } } });
      const rodadas = await pausarTudo(rig);
      expect(desfechos(rodadas)).toEqual(['lancou', 'fim']);
      expect(rodadas.map((r) => r.tentativa)).toEqual([0, 1]);
      expect(rig.puts()).toHaveLength(1);
      expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
      expect(rig.lido().emEscrita).toEqual({});
      // The pause landed on the first attempt: the retry finds the product already out.
      expect(codigosDasNotas(rig)).toEqual([N.jaForaDaLoja]);
      expect(rig.paiNaLoja().ativo).toBe(false);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it.each([
    ['blocked', { bloqueado: true }, CODIGO_ANUNCIO_LI.produtoBloqueado, 'está bloqueado'],
    [
      'a simple product',
      { tipo: 'normal' },
      CODIGO_ANUNCIO_LI.familiaDiferente,
      'Na loja, SKU-A não é um produto com variações.',
    ],
  ])('%s ⇒ its error naming the main product, zero PUT', async (_caso, pai, codigo, trecho) => {
    const rig = montarStatusLi({ pai });
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo });
    expect(rig.lido().mensagem).toContain('SKU-A');
    expect(rig.lido().mensagem).toContain(trecho);
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a detail answering another id ⇒ `familia-diferente`, zero PUT', async () => {
    const rig = montarStatusLi();
    rig.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(200, paiNaLojaLi({ id: 999 }))));
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.familiaDiferente,
    });
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a store that ignores the PUT ⇒ three PUTs, then `loja-nao-respondeu`', async () => {
    const rig = montarStatusLi({ loja: { gravacaoProduto: ignoraAtivo } });
    const rodadas = await pausarTudo(rig);
    expect(desfechos(rodadas)).toEqual(['pausa', 'pausa', 'pausa', 'fim']);
    expect(rig.puts()).toHaveLength(3);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
    });
    expect(rig.lido().mensagem).toContain('O produto ainda pode estar à venda.');
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.invariantes()).toEqual([]);
  });

  it('near-miss: the third look finds it hidden ⇒ `concluido`', async () => {
    const rig = montarStatusLi({ loja: { gravacaoProduto: ignoraAtivo } });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    for (let i = 0; i < 3; i++) await rig.rodarProxima();
    rig.paiNaLoja().ativo = false;
    await rig.rodarTudo();
    expect(rig.puts()).toHaveLength(3);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.invariantes()).toEqual([]);
  });

  it('a detail with no `apelido` ⇒ `sem-copia-segura`, ONE WARN line naming the field, zero PUT', async () => {
    const rig = montarStatusLi({ pai: { apelido: undefined } });
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.semCopiaSegura });
    const linhas = rig.logger.warn.mock.calls.filter(
      ([m]) => m === '[loja-integrada/anuncio] sem-copia-segura',
    );
    expect(linhas).toEqual([
      [
        '[loja-integrada/anuncio] sem-copia-segura',
        { contaId: CONTA, produtoId: RAIZ, idLi: ID_PAI_ANUNCIO_LI, campo: 'apelido' },
      ],
    ]);
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('neighbour: a `gtin` that is `null` ⇒ sent without the key', async () => {
    const rig = montarStatusLi({ pai: { gtin: null } });
    await pausarTudo(rig);
    expect(rig.lido().estado).toBe(E.concluido);
    expect(Object.hasOwn(rig.corpoDosPuts()[0] ?? {}, 'gtin')).toBe(false);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a detail the restore line cannot carry ⇒ `sem-copia-segura`, no WARN line of ours, zero PUT', async () => {
    const rig = montarStatusLi({ pai: { descricao_completa: `<p>${'x'.repeat(210_000)}</p>` } });
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.semCopiaSegura });
    expect(rig.logger.warn).not.toHaveBeenCalledWith(
      '[loja-integrada/anuncio] sem-copia-segura',
      expect.anything(),
    );
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a Pausar that ends well leaves an open lost-value aviso open, and closes a Pausar’s own (pair)', async () => {
    // A lost value: the PUT wipes the description and its reply is lost.
    const perdido = montarStatusLi({
      loja: {
        gravacaoProduto: gravarProdutoApagandoLi(['descricao_completa']),
        putProduto: { uma: [{ perdida: true, chegou: true }] },
      },
    });
    await pausarTudo(perdido);
    expect(perdido.lido().codigo).toBe(CODIGO_ANUNCIO_LI.dadoPerdido);
    await pausarTudo(perdido);
    expect(perdido.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(perdido.db.ler(perdido.caminhos.avisoStatus)).toMatchObject({
      motivo: CODIGO_ANUNCIO_LI.dadoPerdido,
    });
    expect(avisoAberto(perdido)).toBe(true);

    const recusado = montarStatusLi({
      loja: { putProduto: { uma: [{ status: 403, chegou: false }] } },
    });
    await pausarTudo(recusado);
    expect(avisoAberto(recusado)).toBe(true);
    await pausarTudo(recusado);
    expect(recusado.lido().estado).toBe(E.concluido);
    expect(avisoAberto(recusado)).toBe(false);
    expect(perdido.invariantes()).toEqual([]);
    expect(recusado.invariantes()).toEqual([]);
  });
});

/* ----------------------------------- the brake ----------------------------------- */

describe('Pausar — the brake', () => {
  it('the PUT wipes the description and its reply is lost ⇒ a strike, then `dado-perdido` (critico), ONE PUT', async () => {
    const rig = montarStatusLi({
      loja: {
        gravacaoProduto: gravarProdutoApagandoLi(['descricao_completa']),
        putProduto: { uma: [{ perdida: true, chegou: true }] },
      },
    });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect('erro' in (await rig.rodarProxima())).toBe(true);
    expect(desfechos([await rig.rodarProxima()])).toEqual(['pausa']);
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ vezes: 1 });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.dadoPerdido,
    });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.db.ler(rig.caminhos.avisoStatus)).toMatchObject({
      motivo: CODIGO_ANUNCIO_LI.dadoPerdido,
      severidade: SEVERIDADE_AVISO.critico,
    });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a 2xx PUT that wipes, its read-back 429 ⇒ the fingerprint kept; the next GETs ⇒ two strikes, no second PUT', async () => {
    const rig = montarStatusLi({
      loja: { gravacaoProduto: gravarProdutoApagandoLi(['descricao_completa']) },
    });
    rig.depoisDoPut(429);
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect(desfechos([await rig.rodarProxima()])).toEqual(['pausa']);
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ vezes: 0 });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.dadoPerdido });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('pair: the same without the wipe ⇒ confirmed ⇒ `concluido`', async () => {
    const rig = montarStatusLi();
    rig.depoisDoPut(429);
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('every attempt dies after a landed wiping PUT, and a NEW Pausar judges the fingerprint left ⇒ two strikes', async () => {
    const rig = montarStatusLi({
      loja: {
        gravacaoProduto: gravarProdutoApagandoLi(['descricao_completa']),
        putProduto: { uma: [{ perdida: true, chegou: true }] },
      },
    });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect('erro' in (await rig.rodarProxima())).toBe(true);
    // The two retries die on a deciding GET the store refuses for good.
    rig.p.fila.push(
      naProxima(DETALHE, 'GET', () => respostaJson(400, {})),
      naProxima(DETALHE, 'GET', () => respostaJson(400, {})),
    );
    expect(desfechos(await rig.rodarTudo())).toEqual(['lancou', 'lancou']);
    expect(rig.lido()).toMatchObject({ estado: E.erro });
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ vezes: 0 });

    const rodadas = await pausarTudo(rig);
    expect(desfechos(rodadas)).toEqual(['pausa', 'fim']);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.dadoPerdido });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a read-back one read late ⇒ a look; the next GET shows it hidden ⇒ `concluido`, ONE PUT, nothing lost', async () => {
    const rig = montarStatusLi({ loja: { leiturasAtrasadas: 1 } });
    const rodadas = await pausarTudo(rig);
    expect(desfechos(rodadas)).toEqual(['pausa', 'fim']);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a field read before and unreadable now ⇒ a look, no strike; read again ⇒ confirmed', async () => {
    const rig = montarStatusLi();
    let putou = false;
    rig.p.fila.push((r) => {
      if (r.metodo === 'PUT') putou = true;
      if (!putou || r.metodo !== 'GET') return null;
      return respostaJson(200, { ...rig.paiNaLoja(), categorias: ['nao-e-uma-uri'] });
    });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect(desfechos([await rig.rodarProxima()])).toEqual(['pausa']);
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ vezes: 0 });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a fingerprint of an earlier store product ⇒ ignored and removed, no false `dado-perdido`', async () => {
    const rig = montarStatusLi();
    const velha = { idLi: 999, resumo: RESUMO, vezes: 1, despacho: 'despacho-velho', em: 1 };
    rig.db.seed(rig.caminhos.doc, docComEntrada(velha));
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a photo changed in the panel after the PUT ⇒ confirmed (photos are not fingerprinted)', async () => {
    const rig = montarStatusLi({
      loja: { putProduto: { uma: [{ perdida: true, chegou: true }] } },
    });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect('erro' in (await rig.rodarProxima())).toBe(true);
    const foto = {
      caminho: 'fotos/9.jpg',
      id: 9,
      imagem_id: 1_000_009,
      mime: 'image/jpeg',
      posicao: '0',
      principal: true,
      produto: '/api/v1/produto/500',
      resource_uri: '/api/v1/produto_imagem/9',
    };
    expect(rig.paiNaLoja().imagens).toEqual([]);
    Object.assign(rig.paiNaLoja(), { imagens: [foto], imagem_principal: foto });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    ['younger than the in-flight window ⇒ a wait, ZERO calls', 1, 'pausa', []],
    ['as old as the window ⇒ judged', 0, 'fim', ['GET', 'PUT', 'GET']],
  ] as const)('another dispatch’s fingerprint %s', async (_caso, folgaMs, desfecho, metodos) => {
    const rig = montarStatusLi();
    // The dispatch runs 1 s after the click.
    const em = AGORA_MS + 1_000 - PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS + folgaMs;
    const outra = { idLi: ID_PAI_ANUNCIO_LI, resumo: RESUMO, vezes: 0, despacho: 'despacho-x', em };
    rig.db.seed(rig.caminhos.doc, docComEntrada(outra));
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect(desfechos([await rig.rodarProxima()])).toEqual([desfecho]);
    expect(rig.metodos()).toEqual(metodos);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a deciding GET that does not say a fingerprinted field keeps the fingerprint: the wipe still ends `dado-perdido`', async () => {
    const rig = montarStatusLi({
      loja: {
        gravacaoProduto: gravarProdutoApagandoLi(['descricao_completa']),
        putProduto: { uma: [{ perdida: true, chegou: true }] },
      },
    });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect('erro' in (await rig.rodarProxima())).toBe(true);
    rig.p.fila.push(
      naProxima(DETALHE, 'GET', () =>
        respostaJson(200, { ...rig.paiNaLoja(), categorias: ['nao-e-uma-uri'] }),
      ),
    );
    expect(desfechos([await rig.rodarProxima()])).toEqual(['pausa']);
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ vezes: 0 });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.dadoPerdido });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('⚠️ NEAR-MISS: a read-back showing a field otherwise, then the echoed value again ⇒ one strike, a look, `concluido`', async () => {
    const rig = montarStatusLi();
    let putou = false;
    rig.p.fila.push((r) => {
      if (r.metodo === 'PUT') putou = true;
      if (!putou || r.metodo !== 'GET') return null;
      return respostaJson(200, { ...rig.paiNaLoja(), descricao_completa: '' });
    });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect(desfechos([await rig.rodarProxima()])).toEqual(['pausa']);
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ vezes: 1 });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('an Enviar’s fingerprint whose sent name the store holds as a third, non-empty value ⇒ not kept, no strike: the Pausar goes on', async () => {
    const rig = montarStatusLi();
    const edicao = impressaoDoCorpoLi(
      liProdutoCompletoDetalheSchema.parse(paiNaLojaLi({ nome: 'Produto 499' })),
      edicaoDoPaiLi({ nome: 'Produto novo' }),
      { idLi: ID_PAI_ANUNCIO_LI, despacho: 'despacho-x', agoraMs: 1 },
    );
    rig.db.seed(rig.caminhos.doc, docComEntrada({ ...edicao }));
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('gone, a 404, with a judged fingerprint of that product left ⇒ `concluido`, the fingerprint removed', async () => {
    const rig = montarStatusLi();
    const velha = {
      idLi: ID_PAI_ANUNCIO_LI,
      resumo: RESUMO,
      vezes: 0,
      despacho: 'despacho-x',
      em: 1,
    };
    rig.db.seed(rig.caminhos.doc, docComEntrada(velha));
    rig.p.estado.produtos.delete(ID_PAI_ANUNCIO_LI);
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a judged fingerprint is removed when the echo refuses the body (`sem-copia-segura`)', async () => {
    const rig = montarStatusLi({ pai: { removido: null } });
    const velha = {
      idLi: ID_PAI_ANUNCIO_LI,
      resumo: RESUMO,
      vezes: 0,
      despacho: 'despacho-x',
      em: 1,
    };
    rig.db.seed(rig.caminhos.doc, docComEntrada(velha));
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.semCopiaSegura });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });
});

/* ------------------------------------ guards ------------------------------------ */

describe('Pausar — guards', () => {
  it('a job whose members lost the root ⇒ `TypeError`, nothing sent', async () => {
    const rig = montarStatusLi();
    rig.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(429, {})));
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect(desfechos([await rig.rodarProxima()])).toEqual(['pausa']);
    rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), membros: [] });
    const r = await rig.rodarProxima();
    expect('erro' in r && r.erro).toBeInstanceOf(TypeError);
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });
});

/* ------------------------------ the worst one step ------------------------------ */

describe('the slowest one step, measured', () => {
  // Each row runs the real engine's waits on the rig's clock; CI runs it several times slower.
  it(
    'a Pausar sent and read back takes exactly PIOR_PASSO_ANUNCIO_LI_MS',
    { timeout: 30_000 },
    async () => {
      const rig = montarStatusLi(CRONOMETRADO);
      const [rodada] = await pausarTudo(rig);
      expect(rig.p.chamadas()).toEqual([`GET ${DETALHE}`, `PUT ${PUT}`, `GET ${DETALHE}`]);
      expect(rodada?.decorridoMs).toBe(PIOR_PASSO_ANUNCIO_LI_MS);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it.each([
    [
      'a PUT refused with 401, the confirming read too',
      (rig: RigStatusLi) =>
        rig.p.fila.push(
          naProxima(PUT, 'PUT', () => respostaJson(401, {})),
          naProxima(DETALHE, 'GET', () => respostaJson(401, {})),
        ),
    ],
    [
      'a PUT refused with 403, the confirming read fine',
      (rig: RigStatusLi) => rig.p.fila.push(naProxima(PUT, 'PUT', () => respostaJson(403, {}))),
    ],
  ])('no step is slower: %s', { timeout: 30_000 }, async (_caso, preparar) => {
    const rig = montarStatusLi(CRONOMETRADO);
    preparar(rig);
    const rodadas = await pausarTudo(rig);
    expect(rodadas).toHaveLength(1);
    expect(rodadas[0]?.decorridoMs).toBeLessThanOrEqual(PIOR_PASSO_ANUNCIO_LI_MS);
    expect(rig.invariantes()).toEqual([]);
  });
});

/* ===================================== Reativar ===================================== */

/** Store product `id` gone. */
const tirarDaLoja =
  (id: number) =>
  (rig: RigStatusLi): void => {
    rig.p.estado.produtos.delete(id);
  };

/** `over` written onto a store product, which must exist. */
function mudarNaLoja(rig: RigStatusLi, id: number, over: DocData): void {
  const produto = rig.p.estado.produtos.get(id);
  if (produto === undefined) throw new Error(`produto ${String(id)} fora da loja`);
  Object.assign(produto, over);
}

const mudarPai = (over: DocData) => (rig: RigStatusLi) => mudarNaLoja(rig, ID_PAI_ANUNCIO_LI, over);
const mudarFilho = (over: DocData) => (rig: RigStatusLi) =>
  mudarNaLoja(rig, ID_FILHO_ANUNCIO_LI, over);

/**
 * The main product out of sale in the store, three ways, with the error each one ends in and what
 * its sentence tells the person to do about the main product.
 */
const PAI_FORA_DE_VENDA = [
  [
    'gone (404)',
    tirarDaLoja(ID_PAI_ANUNCIO_LI),
    'produtoNaoEncontrado',
    'Desvincule o produto inteiro',
  ],
  ['in the trash', mudarPai({ removido: true }), 'produtoRemovido', 'está na lixeira'],
  ['blocked', mudarPai({ bloqueado: true }), 'produtoBloqueado', 'está bloqueado'],
] as const;

/** A Reativar click and every task it queues. */
async function reativarTudo(rig: RigStatusLi): Promise<RodadaStatusLi[]> {
  expect((await rig.iniciar(reativar)).kind).toBe('iniciado');
  return rig.rodarTudo();
}

/** A Reativar click and its first dispatch (the `seq` 0 check and the gate). */
async function ateOPortao(rig: RigStatusLi): Promise<RodadaStatusLi> {
  expect((await rig.iniciar(reativar)).kind).toBe('iniciado');
  return rig.rodarProxima();
}

/**
 * One more variation `idLi` under the main product: in the store (visible, with a full price unless
 * `loja` says otherwise) and in its list, and in the ERP linked for the conta unless `erp` is false.
 */
function outroFilho(
  rig: RigStatusLi,
  idLi: number,
  o: { readonly loja?: DocData; readonly erp?: boolean } = {},
): void {
  const n = String(idLi - ID_PAI_ANUNCIO_LI);
  rig.p.estado.produtos.set(
    idLi,
    detalheFilhoDaLojaLi(idLi, ID_PAI_ANUNCIO_LI, {
      sku: `SKU-A-${n}`,
      preco_cheio: '10.00',
      ...o.loja,
    }),
  );
  const pai = rig.paiNaLoja();
  pai.filhos = [...(Array.isArray(pai.filhos) ? pai.filhos : []), uriProdutoLi(idLi)];
  if (o.erp === false) return;
  const erpId = `prod-filho-${n}`;
  rig.db.seed(`produtos/${erpId}`, {
    sku: `SKU-A-${n}`,
    nome: `Produto A ${n}`,
    paiId: RAIZ,
    integracoesComProduto: [CONTA],
  });
  seedLinkFilho(rig.db, erpId, `link-${String(idLi)}`, CONTA, idLi, {
    paiProdutoIntegradaId: ID_PAI_ANUNCIO_LI,
  });
}

const chamadasDePreco = (rig: RigStatusLi) =>
  rig.p.chamadas().filter((c) => c.startsWith(`GET ${PRECOS}`));

describe('Reativar — the gate', () => {
  it('the gate passes with nothing to check ⇒ `mostrar-pai` next; ONE price read, no PUT; then ONE PUT repeating every store value with `ativo: true`', async () => {
    const rig = ocultoStatusLi();
    const antes = structuredClone(rig.paiNaLoja());
    expect(desfechos([await ateOPortao(rig)])).toEqual(['passo']);
    expect(rig.lido().gate).toEqual({ ids: [ID_FILHO_ANUNCIO_LI], aConferir: [], voltas: 0 });
    expect(rig.lido().passo).toMatchObject({ produtoId: RAIZ, etapa: ETAPA.mostrarPai });
    expect(rig.p.chamadas()).toEqual([`GET ${DETALHE}`, `GET ${PRECOS}501`]);

    expect(desfechos(await rig.rodarTudo())).toEqual(['fim']);
    expect(rig.p.chamadas().slice(2)).toEqual([`GET ${DETALHE}`, `PUT ${PUT}`, `GET ${DETALHE}`]);
    expect(rig.corpoDosPuts()).toMatchObject([{ ativo: true, sku: 'SKU-A' }]);
    // The store replaces a product with the body and keeps the weight as text.
    expect(rig.paiNaLoja()).toEqual({ ...antes, ativo: true, peso: '0.2' });
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      pausado: false,
      codigo: null,
      avisos: [],
    });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.invariantes()).toEqual([]);
  });

  it('the gate’s ERP read rides the manual push’s index', async () => {
    const rig = ocultoStatusLi();
    await ateOPortao(rig);
    const consulta = rig.db.consultas.find((c) => c.colecao === 'produtos');
    expect(consulta?.filtros).toEqual([
      [CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI[0], '==', RAIZ],
      [CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI[1], 'array-contains', CONTA],
    ]);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    ['10.00', []],
    [10, []],
    ['0.00', [ID_FILHO_ANUNCIO_LI]],
    [0, [ID_FILHO_ANUNCIO_LI]],
    [null, [ID_FILHO_ANUNCIO_LI]],
    ['abc', [ID_FILHO_ANUNCIO_LI]],
  ])('a visible variation whose full price is %j ⇒ to check: %j', async (preco, aConferir) => {
    const rig = ocultoStatusLi({ filho: { preco_cheio: preco } });
    await ateOPortao(rig);
    expect(rig.lido().gate).toMatchObject({ ids: [ID_FILHO_ANUNCIO_LI], aConferir });
    const proxima = aConferir.length > 0 ? ETAPA.conferirFilho : ETAPA.mostrarPai;
    expect(rig.lido().passo).toMatchObject({ etapa: proxima });
    expect(rig.invariantes()).toEqual([]);
  });

  it('a visible variation without a price ⇒ `conferir-filho` ⇒ `filho-sem-preco`, the main product stays hidden', async () => {
    const rig = ocultoStatusLi({ filho: { preco_cheio: null } });
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.filhoSemPreco });
    expect(rig.lido().mensagem).toContain('A variação SKU-A-1 está visível na loja sem preço.');
    expect(rig.puts()).toEqual([]);
    expect(rig.paiNaLoja().ativo).toBe(false);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each(['documents/integracao/conta-1', 'integracao/conta-1'])(
    'the variation’s link in the stored conta-ref form %s counts ⇒ the gate passes',
    async (ref) => {
      const rig = ocultoStatusLi();
      seedLinkFilho(rig.db, FILHO, 'link-501', CONTA, ID_FILHO_ANUNCIO_LI, {
        contaLojaIntegrada: ref,
        paiProdutoIntegradaId: ID_PAI_ANUNCIO_LI,
      });
      await reativarTudo(rig);
      expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
      expect(rig.puts()).toHaveLength(1);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it.each([
    ['in the store’s trash', { removido: true }],
    ['of another conta', { contaLojaIntegrada: 'documents/integracao/conta-2' }],
  ])(
    '⚠️ NEAR-MISS: the only variation link %s is not counted ⇒ `conferencia` with the unfinished-send problem, zero price reads',
    async (_caso, over) => {
      const rig = ocultoStatusLi();
      seedLinkFilho(rig.db, FILHO, 'link-501', CONTA, ID_FILHO_ANUNCIO_LI, {
        paiProdutoIntegradaId: ID_PAI_ANUNCIO_LI,
        ...over,
      });
      await reativarTudo(rig);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.conferencia });
      expect(rig.lido().problemas).toMatchObject([
        { produtoId: RAIZ, codigo: CODIGO_RECUSA_ANUNCIO_LI.envioNaoTerminou },
      ]);
      expect(chamadasDePreco(rig)).toEqual([]);
      expect(rig.puts()).toEqual([]);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it('every linked variation believed hidden ⇒ `conferencia` with the unfinished-send problem, zero price reads', async () => {
    const rig = ocultoStatusLi();
    rig.db.seed(rig.caminhos.doc, docAnterior({ ocultos: { [FILHO]: ID_FILHO_ANUNCIO_LI } }));
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.conferencia });
    expect(rig.lido().problemas).toMatchObject([
      { produtoId: RAIZ, codigo: CODIGO_RECUSA_ANUNCIO_LI.envioNaoTerminou },
    ]);
    expect(rig.p.chamadas()).toEqual([`GET ${DETALHE}`]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('neighbour: one linked variation not believed hidden ⇒ the gate passes; the believed one, hidden, is checked and passes', async () => {
    const rig = ocultoStatusLi({ filho: { ativo: false } });
    outroFilho(rig, 502);
    rig.db.seed(rig.caminhos.doc, docAnterior({ ocultos: { [FILHO]: ID_FILHO_ANUNCIO_LI } }));
    await ateOPortao(rig);
    expect(rig.lido().gate).toEqual({ ids: [501, 502], aConferir: [501], voltas: 0 });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a variation linked in the ERP but missing from the store’s list stays out of the gate ⇒ the main product is shown', async () => {
    const rig = ocultoStatusLi();
    rig.db.seed('produtos/prod-filho-9', {
      sku: 'SKU-A-9',
      nome: 'Produto A 9',
      paiId: RAIZ,
      integracoesComProduto: [CONTA],
    });
    seedLinkFilho(rig.db, 'prod-filho-9', 'link-777', CONTA, 777, {
      paiProdutoIntegradaId: ID_PAI_ANUNCIO_LI,
    });
    await ateOPortao(rig);
    expect(rig.lido().gate).toEqual({ ids: [ID_FILHO_ANUNCIO_LI], aConferir: [], voltas: 0 });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    [false, E.erro, 0],
    [true, E.concluido, 1],
  ] as const)(
    'a variation believed hidden that someone showed, stock managed %s ⇒ %s, %i PUT',
    async (gerenciado, estado, puts) => {
      const rig = ocultoStatusLi({ filho: { estoque_gerenciado: gerenciado } });
      outroFilho(rig, 502);
      rig.db.seed(rig.caminhos.doc, docAnterior({ ocultos: { [FILHO]: ID_FILHO_ANUNCIO_LI } }));
      await reativarTudo(rig);
      expect(rig.lido().estado).toBe(estado);
      if (!gerenciado) {
        expect(rig.lido().codigo).toBe(CODIGO_ANUNCIO_LI.filhoSemEstoqueGerenciado);
        expect(rig.lido().mensagem).toContain('A variação SKU-A-1 está visível');
      }
      expect(rig.puts()).toHaveLength(puts);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it('a visible variation WITH a price and unmanaged stock is not checked: the main product is shown', async () => {
    const rig = ocultoStatusLi({ filho: { estoque_gerenciado: false, preco_cheio: '10.00' } });
    await reativarTudo(rig);
    expect(rig.lido().gate).toMatchObject({ aConferir: [] });
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('the main product already visible ⇒ `concluido`, not paused, zero PUT, zero price reads', async () => {
    const rig = montarStatusLi();
    expect(desfechos(await reativarTudo(rig))).toEqual(['fim']);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false, avisos: [] });
    expect(rig.p.chamadas()).toEqual([`GET ${DETALHE}`]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a variation list that does not read ⇒ a look, zero price reads', async () => {
    const rig = ocultoStatusLi({ pai: { filhos: 'nao-e-uma-lista' } });
    expect(desfechos([await ateOPortao(rig)])).toEqual(['pausa']);
    expect(rig.p.chamadas()).toEqual([`GET ${DETALHE}`]);
    expect(rig.lido().passo).toMatchObject({ etapa: ETAPA.gate, pausas: 1 });
    expect(rig.invariantes()).toEqual([]);
  });

  it('neighbour: a `null` variation list is an empty one ⇒ no linked variation in the store ⇒ `conferencia`', async () => {
    const rig = ocultoStatusLi({ pai: { filhos: null } });
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.conferencia });
    expect(rig.lido().problemas).toMatchObject([
      { codigo: CODIGO_RECUSA_ANUNCIO_LI.envioNaoTerminou },
    ]);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each(PAI_FORA_DE_VENDA)(
    'the main product %s ⇒ its error, zero price reads, zero PUT',
    async (_caso, preparar, chave, trecho) => {
      const rig = ocultoStatusLi();
      preparar(rig);
      await reativarTudo(rig);
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI[chave] });
      expect(rig.lido().mensagem).toContain('SKU-A: o produto 500');
      expect(rig.lido().mensagem).toContain(trecho);
      expect(chamadasDePreco(rig)).toEqual([]);
      expect(rig.puts()).toEqual([]);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it('a price read answered 429 ⇒ a look; the next gate reads again and passes', async () => {
    const rig = ocultoStatusLi();
    rig.p.fila.push(naProxima(`${PRECOS}501`, 'GET', () => respostaJson(429, {})));
    const rodadas = await reativarTudo(rig);
    expect(desfechos(rodadas)).toEqual(['pausa', 'passo', 'fim']);
    expect(chamadasDePreco(rig)).toHaveLength(2);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(rig.invariantes()).toEqual([]);
  });

  it('a price read answered 401 ⇒ the conta parked, `erro credencial`, zero PUT', async () => {
    const rig = ocultoStatusLi();
    rig.p.fila.push(naProxima(`${PRECOS}501`, 'GET', () => respostaJson(401, {})));
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.credencial });
    expect(rig.db.ler(caminhoCredencial(CONTA))?.reconexaoPendente).toMatchObject({
      status: 401,
    });
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    ['visible ⇒ `filho-sem-preco`', {}, E.erro, 0],
    ['hidden ⇒ allowed', { ativo: false }, E.concluido, 1],
  ] as const)('a variation only in the store, at `0.00`, %s', async (_caso, loja, estado, puts) => {
    const rig = ocultoStatusLi();
    outroFilho(rig, 502, { loja: { preco_cheio: '0.00', ...loja }, erp: false });
    await reativarTudo(rig);
    expect(rig.lido().gate).toMatchObject({ ids: [501, 502] });
    expect(rig.lido().estado).toBe(estado);
    if (estado === E.erro) {
      expect(rig.lido().codigo).toBe(CODIGO_ANUNCIO_LI.filhoSemPreco);
      expect(rig.lido().mensagem).toContain('A variação SKU-A-2 ');
    }
    expect(rig.puts()).toHaveLength(puts);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a variation with no SKU is named by its store id', async () => {
    const rig = ocultoStatusLi();
    outroFilho(rig, 502, { loja: { preco_cheio: null, sku: ' ' }, erp: false });
    await reativarTudo(rig);
    expect(rig.lido().codigo).toBe(CODIGO_ANUNCIO_LI.filhoSemPreco);
    expect(rig.lido().mensagem).toContain('A variação 502 está visível');
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    ['hidden, with no price', mudarFilho({ ativo: false, preco_cheio: null })],
    ['gone (404)', tirarDaLoja(ID_FILHO_ANUNCIO_LI)],
    ['in the trash, with no price', mudarFilho({ removido: true, preco_cheio: null })],
  ])(
    'a variation %s is checked and allowed ⇒ the main product is shown',
    async (_caso, preparar) => {
      const rig = ocultoStatusLi();
      preparar(rig);
      await ateOPortao(rig);
      expect(rig.lido().gate).toMatchObject({ aConferir: [501] });
      await rig.rodarTudo();
      expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
      expect(rig.puts()).toHaveLength(1);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it('more variations than one price read takes ⇒ the first 100 read, the rest checked one by one', async () => {
    const rig = ocultoStatusLi({ filho: { estoque_gerenciado: true } });
    for (let id = 502; id <= 601; id++) {
      outroFilho(rig, id, { loja: { estoque_gerenciado: true }, erp: false });
    }
    await ateOPortao(rig);
    const lidos = Array.from({ length: 100 }, (_, i) => 501 + i);
    expect(chamadasDePreco(rig)).toEqual([`GET ${PRECOS}${lidos.join(';')}`]);
    expect(rig.lido().gate).toMatchObject({ aConferir: [601] });
    expect(rig.lido().gate?.ids).toHaveLength(101);
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the only linked variation believed hidden at ANOTHER store id is not believed ⇒ the gate passes, ONE PUT', async () => {
    const rig = ocultoStatusLi();
    rig.db.seed(rig.caminhos.doc, docAnterior({ ocultos: { [FILHO]: 999 } }));
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a variation whose `ativo` is no boolean is checked as visible ⇒ `filho-sem-preco`, zero PUT', async () => {
    const rig = ocultoStatusLi({ filho: { ativo: null, preco_cheio: null } });
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.filhoSemPreco });
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('⚠️ NEAR-MISS: a main product whose `ativo` is null is not "already visible" ⇒ the gate runs, ONE PUT shows it', async () => {
    const rig = montarStatusLi({ pai: { ativo: null } });
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(chamadasDePreco(rig)).toHaveLength(1);
    expect(rig.corpoDosPuts()).toMatchObject([{ ativo: true }]);
    expect(rig.invariantes()).toEqual([]);
  });
});

describe('Reativar — `mostrar-pai`', () => {
  it('a variation listed after the gate ⇒ back to the gate, which checks it before any PUT', async () => {
    const rig = ocultoStatusLi();
    await ateOPortao(rig);
    outroFilho(rig, 502, { loja: { preco_cheio: '0.00' }, erp: false });
    expect(desfechos([await rig.rodarProxima()])).toEqual(['passo']);
    expect(rig.lido().gate).toEqual({ ids: [], aConferir: [], voltas: 1 });
    expect(rig.lido().passo).toMatchObject({ etapa: ETAPA.gate });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.filhoSemPreco });
    expect(rig.lido().gate).toMatchObject({ ids: [501, 502], aConferir: [502], voltas: 1 });
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    [3, E.concluido, 1],
    [4, E.erro, 0],
  ] as const)(
    'the list changing %i times between the gate and the PUT ⇒ %s, %i PUT',
    async (vezes, estado, puts) => {
      const rig = ocultoStatusLi();
      await ateOPortao(rig);
      for (let k = 1; k <= vezes; k++) {
        outroFilho(rig, 501 + k, { erp: false });
        await rig.rodarProxima();
        if (rig.pendentes() === 0) break;
        expect(rig.lido().gate).toEqual({ ids: [], aConferir: [], voltas: k });
        await rig.rodarProxima();
      }
      await rig.rodarTudo();
      expect(rig.lido().estado).toBe(estado);
      if (estado === E.erro) {
        expect(rig.lido().codigo).toBe(CODIGO_ANUNCIO_LI.lojaNaoRespondeu);
      }
      expect(rig.puts()).toHaveLength(puts);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it('the main product shown meanwhile ⇒ `concluido`, zero PUT', async () => {
    const rig = ocultoStatusLi();
    await ateOPortao(rig);
    mudarPai({ ativo: true })(rig);
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it.each(PAI_FORA_DE_VENDA)(
    'the main product %s after the gate ⇒ its error, zero PUT',
    async (_caso, preparar, chave, trecho) => {
      const rig = ocultoStatusLi();
      await ateOPortao(rig);
      preparar(rig);
      await rig.rodarTudo();
      expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI[chave] });
      expect(rig.lido().mensagem).toContain(trecho);
      expect(rig.puts()).toEqual([]);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it('a read-back one read late ⇒ the fingerprint kept, the run waits it out, then sees it shown ⇒ `concluido`, ONE PUT', async () => {
    const rig = ocultoStatusLi({ loja: { leiturasAtrasadas: 1 } });
    const rodadas = await reativarTudo(rig);
    expect(desfechos(rodadas)).toEqual([
      'passo',
      'pausa',
      'pausa',
      'pausa',
      'pausa',
      'pausa',
      'fim',
    ]);
    expect(rig.puts()).toHaveLength(1);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.invariantes()).toEqual([]);
  });

  it('three looks the store did not answer (429) ⇒ `loja-nao-respondeu`, zero PUT', async () => {
    const rig = ocultoStatusLi();
    await ateOPortao(rig);
    for (let i = 0; i < 3; i++) {
      rig.p.fila.push(naProxima(DETALHE, 'GET', () => respostaJson(429, {})));
    }
    expect(desfechos(await rig.rodarTudo())).toEqual(['pausa', 'pausa', 'pausa', 'fim']);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
    });
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a store that ignores the PUT ⇒ three PUTs, then `loja-nao-respondeu`, without the pause caveat; the last show’s fingerprint stays', async () => {
    const rig = ocultoStatusLi({ loja: { gravacaoProduto: ignoraAtivo } });
    await reativarTudo(rig);
    expect(rig.puts()).toHaveLength(3);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
    });
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ idLi: ID_PAI_ANUNCIO_LI, vezes: 0 });
    expect(rig.lido().mensagem).not.toContain('à venda');
    expect(rig.invariantes()).toEqual([]);
  });

  it('a PUT refused with 403 ⇒ `recusado-pela-loja`, without the pause caveat', async () => {
    const rig = ocultoStatusLi({ loja: { putProduto: { uma: [{ status: 403, chegou: false }] } } });
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja,
    });
    expect(rig.lido().mensagem).not.toContain('à venda');
    expect(rig.invariantes()).toEqual([]);
  });

  it('the valve in dry-run ⇒ `simulado` at `mostrar-pai`, after a real gate', async () => {
    const rig = ocultoStatusLi({ valvula: MODO_LI.dryRun });
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.simulado, pausado: false });
    expect(codigosDasNotas(rig)).toEqual([N.simulacao]);
    expect(chamadasDePreco(rig)).toHaveLength(1);
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a detail with no `apelido` ⇒ `sem-copia-segura` naming the resume, zero PUT', async () => {
    const rig = ocultoStatusLi({ pai: { apelido: undefined } });
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.semCopiaSegura });
    expect(rig.lido().mensagem).toContain('Não foi possível reativar SKU-A');
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a variation list that stops reading after the gate ⇒ back to the gate, zero PUT', async () => {
    const rig = ocultoStatusLi();
    await ateOPortao(rig);
    mudarPai({ filhos: 'nao-e-uma-lista' })(rig);
    expect(desfechos([await rig.rodarProxima()])).toEqual(['passo']);
    expect(rig.lido().gate).toEqual({ ids: [], aConferir: [], voltas: 1 });
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });
});

describe('Reativar — the brake', () => {
  it('a detail answering another id with a fingerprint stored ⇒ `familia-diferente`, the fingerprint kept', async () => {
    const rig = ocultoStatusLi();
    const entrada = { idLi: 500, resumo: RESUMO, vezes: 0, despacho: 'despacho-velho', em: 1 };
    rig.db.seed(rig.caminhos.doc, docComEntrada(entrada));
    rig.p.fila.push(
      naProxima(DETALHE, 'GET', () => respostaJson(200, paiNaLojaLi({ id: 999, ativo: false }))),
    );
    await reativarTudo(rig);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.familiaDiferente,
    });
    expect(rig.lido().emEscrita[RAIZ]).toEqual(entrada);
    expect(rig.invariantes()).toEqual([]);
  });

  it('`mostrar-pai`’s PUT wipes the description and its reply is lost ⇒ two strikes ⇒ `dado-perdido`, ONE PUT', async () => {
    const rig = ocultoStatusLi({
      loja: {
        gravacaoProduto: gravarProdutoApagandoLi(['descricao_completa']),
        putProduto: { uma: [{ perdida: true, chegou: true }] },
      },
    });
    const rodadas = await reativarTudo(rig);
    expect(desfechos(rodadas)).toEqual(['passo', 'lancou', 'pausa', 'fim']);
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.dadoPerdido,
    });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('the gate meeting a dead Pausar’s fingerprint that the store kept ⇒ confirmed and removed, the gate passes', async () => {
    const rig = montarStatusLi({
      loja: { putProduto: { uma: [{ perdida: true, chegou: true }] } },
    });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect('erro' in (await rig.rodarProxima())).toBe(true);
    rig.p.fila.push(
      naProxima(DETALHE, 'GET', () => respostaJson(400, {})),
      naProxima(DETALHE, 'GET', () => respostaJson(400, {})),
    );
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({
      estado: E.erro,
      codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja,
    });
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ vezes: 0 });
    expect(rig.paiNaLoja().ativo).toBe(false);

    expect(desfechos([await ateOPortao(rig)])).toEqual(['passo']);
    expect(rig.lido().emEscrita).toEqual({});
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: false });
    expect(rig.lido().emEscrita).toEqual({});
    expect(rig.corpoDosPuts().map((c) => c.ativo)).toEqual([false, true]);
    expect(rig.invariantes()).toEqual([]);
  });
});

describe('Reativar — guards', () => {
  it('`conferir-filho` with nothing left to check ⇒ `TypeError`, nothing sent', async () => {
    const rig = ocultoStatusLi({ filho: { preco_cheio: null } });
    await ateOPortao(rig);
    expect(rig.lido().passo).toMatchObject({ etapa: ETAPA.conferirFilho });
    const gate = rig.lido().gate;
    rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), gate: { ...gate, aConferir: [] } });
    const r = await rig.rodarProxima();
    expect('erro' in r && r.erro).toBeInstanceOf(TypeError);
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a Reativar whose root member lost its store id ⇒ `TypeError`, nothing sent', async () => {
    const rig = ocultoStatusLi();
    await ateOPortao(rig);
    const membros = [{ produtoId: RAIZ, idLi: null, feito: false, pular: [] }];
    rig.db.seed(rig.caminhos.doc, { ...rig.bruto(), membros });
    const r = await rig.rodarProxima();
    expect('erro' in r && r.erro).toBeInstanceOf(TypeError);
    expect(rig.puts()).toEqual([]);
    expect(rig.invariantes()).toEqual([]);
  });
});

describe('the slowest Reativar steps, measured', () => {
  // Each row runs the real engine's waits on the rig's clock; CI runs it several times slower.
  it(
    'the gate with its price read, `conferir-filho` and `mostrar-pai` sent: none slower than PIOR_PASSO_ANUNCIO_LI_MS',
    { timeout: 30_000 },
    async () => {
      const rig = ocultoStatusLi({ ...CRONOMETRADO, filho: { ativo: false, preco_cheio: null } });
      const rodadas = await reativarTudo(rig);
      expect(desfechos(rodadas)).toEqual(['passo', 'passo', 'fim']);
      const tempos = rodadas.map((r) => r.decorridoMs);
      expect(tempos).toEqual([46_000, 24_000, PIOR_PASSO_ANUNCIO_LI_MS]);
      for (const t of tempos) expect(t).toBeLessThanOrEqual(PIOR_PASSO_ANUNCIO_LI_MS);
      expect(rig.invariantes()).toEqual([]);
    },
  );
});
