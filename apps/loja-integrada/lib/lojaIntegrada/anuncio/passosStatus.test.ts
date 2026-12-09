/**
 * The steps of a Pausar (master plan step 11), each through a click: the start core, then the REAL
 * dispatch with the production table, over the fake Firestore and the fake listing store. Every row
 * ends by checking what every pause keeps (`invariantes`). Invented values only; the global `fetch`
 * throws.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { produtoLojaIntegradaLinkCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  CODIGO_NOTA_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  SEVERIDADE_AVISO,
} from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { MODO_LI } from '../core/valvulas';
import { type DocData, asDb } from '../testing/fakeDb';
import { AGORA_MS, caminhoCredencial } from '../testing/fixtures';
import {
  ID_PAI_ANUNCIO_LI,
  gravarProdutoApagandoLi,
  gravarProdutoInteiroLi,
  paiNaLojaLi,
} from '../testing/lojaAnuncioLi';
import { naProxima, respostaJson } from '../testing/plataformaEscritaLi';
import { seedLinkFilho } from '../testing/reconcileEstoqueLi';
import { type RigStatusLi, type RodadaStatusLi, montarStatusLi } from '../testing/rigStatusLi';
import { PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS } from './estadoAnuncio';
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
const E = ESTADO_ANUNCIO_LI;
const { pausar } = ACAO_ANUNCIO_LI;
const N = CODIGO_NOTA_ANUNCIO_LI;

/** Every store call and every wait at its whole length. */
const CRONOMETRADO = { cronometrado: true } as const;

/** A Pausar click and every task it queues. */
async function pausarTudo(rig: RigStatusLi): Promise<RodadaStatusLi[]> {
  expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
  return rig.rodarTudo();
}

const desfechos = (rodadas: readonly RodadaStatusLi[]) =>
  rodadas.map((r) => ('resultado' in r ? r.resultado.desfecho : 'lancou'));
const codigosDasNotas = (rig: RigStatusLi) => rig.lido().avisos.map((a) => a.codigo);
const produtoNaLoja = (rig: RigStatusLi) => rig.p.estado.produtos.get(ID_PAI_ANUNCIO_LI) ?? {};
const avisoAberto = (rig: RigStatusLi) => {
  const aviso = rig.db.ler(rig.caminhos.aviso);
  return aviso !== undefined && (aviso.resolvidoEm ?? null) === null;
};

/** The root's link for the conta, deleted. */
const apagarLinkDaRaiz = (rig: RigStatusLi) =>
  produtoLojaIntegradaLinkCollection.docRef(asDb(rig.db), { produtoId: RAIZ }, 'link-500').delete();

/** A store that keeps every value of a product PUT but `ativo`. */
const ignoraAtivo = (corpo: DocData, detalhe: DocData, estoque: DocData | undefined) =>
  gravarProdutoInteiroLi({ ...corpo, ativo: detalhe.ativo }, detalhe, estoque);

/** The next GET after a PUT answers `status`. */
function depoisDoPut(rig: RigStatusLi, status: number): void {
  let putou = false;
  rig.p.fila.push((r) => {
    if (r.metodo === 'PUT') putou = true;
    return putou && r.metodo === 'GET' ? respostaJson(status, {}) : null;
  });
}

/** A Pausar job that already ended, with a fingerprint left on the root. */
function docComEntrada(entrada: DocData): DocData {
  return {
    contaId: CONTA,
    produtoId: RAIZ,
    acao: 'pausar',
    estado: 'erro',
    execucao: 'exec-0',
    seq: 0,
    pausas: 0,
    atualizadoEm: AGORA_MS - 3_600_000,
    emEscrita: { [RAIZ]: entrada },
  };
}

const RESUMO = { ecoados: {}, enviados: {}, tinhaPreco: false, estoqueGerenciado: false };

/* ------------------------------ happy and simple ------------------------------ */

describe('Pausar — happy and simple', () => {
  it('linked and visible ⇒ ONE GET, ONE PUT repeating every store value with `ativo: false`, ONE read-back ⇒ `concluido`', async () => {
    const rig = montarStatusLi();
    const antes = structuredClone(produtoNaLoja(rig));
    expect(desfechos(await pausarTudo(rig))).toEqual(['fim']);
    expect(rig.p.chamadas()).toEqual([`GET ${DETALHE}`, `PUT ${PUT}`, `GET ${DETALHE}`]);
    // The store replaces a product with the body (anything left out would be emptied) and keeps
    // the weight as text.
    expect(produtoNaLoja(rig)).toEqual({ ...antes, ativo: false, peso: '0.2' });
    expect(rig.corpoDosPuts()[0]).toMatchObject({ ativo: false, sku: 'SKU-A' });
    expect(rig.lido()).toMatchObject({
      estado: E.concluido,
      pausado: true,
      codigo: null,
      emEscrita: {},
      avisos: [],
    });
    expect(rig.registroDosPuts[0]?.reserva).toMatchObject({ idLi: ID_PAI_ANUNCIO_LI, vezes: 0 });
    expect(rig.invariantes()).toEqual([]);
  });

  it.each([
    [
      'already hidden',
      (rig: RigStatusLi) => void Object.assign(produtoNaLoja(rig), { ativo: false }),
    ],
    ['gone from the store (404)', (rig: RigStatusLi) => void rig.p.estado.produtos.delete(500)],
    [
      'in the trash',
      (rig: RigStatusLi) => void Object.assign(produtoNaLoja(rig), { removido: true }),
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

  it('a PUT refused with 401 and a confirming read refused too ⇒ parked, `erro credencial`, aviso raised', async () => {
    const rig = montarStatusLi();
    rig.p.fila.push(
      naProxima(PUT, 'PUT', () => respostaJson(401, {})),
      naProxima(DETALHE, 'GET', () => respostaJson(401, {})),
    );
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo: CODIGO_ANUNCIO_LI.credencial });
    expect(rig.db.ler(caminhoCredencial(CONTA))?.reconexaoPendente).toMatchObject({
      status: 401,
    });
    expect(rig.db.ler(rig.caminhos.aviso)).toMatchObject({
      motivo: CODIGO_ANUNCIO_LI.credencial,
    });
    expect(rig.invariantes()).toEqual([]);
  });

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
      expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true, emEscrita: {} });
      // The pause landed on the first attempt: the retry finds the product already out.
      expect(codigosDasNotas(rig)).toEqual([N.jaForaDaLoja]);
      expect(produtoNaLoja(rig).ativo).toBe(false);
      expect(rig.invariantes()).toEqual([]);
    },
  );

  it.each([
    ['blocked', { bloqueado: true }, CODIGO_ANUNCIO_LI.produtoBloqueado],
    ['a simple product', { tipo: 'normal' }, CODIGO_ANUNCIO_LI.familiaDiferente],
  ])('%s ⇒ its error, zero PUT', async (_caso, pai, codigo) => {
    const rig = montarStatusLi({ pai });
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.erro, codigo });
    expect(rig.lido().mensagem).toContain('SKU-A');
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
    produtoNaLoja(rig).ativo = false;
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
    expect(perdido.db.ler(perdido.caminhos.aviso)).toMatchObject({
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
      emEscrita: {},
    });
    expect(rig.db.ler(rig.caminhos.aviso)).toMatchObject({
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
    depoisDoPut(rig, 429);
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
    depoisDoPut(rig, 429);
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true, emEscrita: {} });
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
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true, emEscrita: {} });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a field read before and unreadable now ⇒ a look, no strike; read again ⇒ confirmed', async () => {
    const rig = montarStatusLi();
    let putou = false;
    rig.p.fila.push((r) => {
      if (r.metodo === 'PUT') putou = true;
      if (!putou || r.metodo !== 'GET') return null;
      return respostaJson(200, { ...produtoNaLoja(rig), categorias: ['nao-e-uma-uri'] });
    });
    expect((await rig.iniciar(pausar)).kind).toBe('iniciado');
    expect(desfechos([await rig.rodarProxima()])).toEqual(['pausa']);
    expect(rig.lido().emEscrita[RAIZ]).toMatchObject({ vezes: 0 });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true, emEscrita: {} });
    expect(rig.puts()).toHaveLength(1);
    expect(rig.invariantes()).toEqual([]);
  });

  it('a fingerprint of an earlier store product ⇒ ignored and removed, no false `dado-perdido`', async () => {
    const rig = montarStatusLi();
    const velha = { idLi: 999, resumo: RESUMO, vezes: 1, despacho: 'despacho-velho', em: 1 };
    rig.db.seed(rig.caminhos.doc, docComEntrada(velha));
    await pausarTudo(rig);
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true, emEscrita: {} });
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
    expect(produtoNaLoja(rig).imagens).toEqual([]);
    Object.assign(produtoNaLoja(rig), { imagens: [foto], imagem_principal: foto });
    await rig.rodarTudo();
    expect(rig.lido()).toMatchObject({ estado: E.concluido, pausado: true, emEscrita: {} });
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
