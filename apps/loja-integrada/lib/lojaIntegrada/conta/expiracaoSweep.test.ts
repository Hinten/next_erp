/**
 * The sweep body, offline, through the REAL `escreverAviso` / `resolverAviso`
 * against the fake.
 */
import { describe, expect, it } from 'vitest';
import { escreverAviso } from '@delfrance/data/admin/avisos';
import {
  ALVO_IMPORTACAO_LI,
  CANAL_AVISO,
  MODO_IMPORTACAO_LI,
  MOTIVO_CATEGORIA_SEM_VINCULO_LI,
  MOTIVO_ESTOQUE_VINCULO_LI,
  MOTIVO_IMPORTACAO_PARADA_LI,
  MOTIVO_PRECO_PARADO_LI,
  MOTIVO_PRECO_RECUSADO_LI,
  STATUS_IMPORTACAO_LI,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  TIPO_AVISO,
} from '@delfrance/schemas';

import {
  agoraUsDe,
  avisarExpiracaoToken,
  avisarReconexaoPendente,
  chaveEstoqueSemErpLi,
  chaveExpiracao,
  chaveImportacaoParada,
  chavePrecoNaoBaixadoLi,
  chavePrecoSemErpLi,
  chaveReconexao,
  relogioDoDocumentoUs,
} from '../avisos/avisos';
import { FakeDb, asDb, grpc, increment } from '../testing/fakeDb';
import {
  AGORA_MS,
  DIA_MS,
  TOKEN_A,
  caminhoAviso,
  caminhoConta,
  caminhoCredencial,
  loggerEspiao,
  seedConta,
  seedCredencial,
} from '../testing/fixtures';
import {
  avisarCategoriaSemVinculoLi,
  sincronizarAvisoDePendenciasLi,
  sincronizarAvisoDeRevisaoFiscalLi,
} from '../importacao/avisosImportacao';
import {
  MAX_PAGINAS_AVISOS_ABERTOS,
  PAGINA_AVISOS_ABERTOS,
  sweepLojaIntegradaTokenExpiry,
} from './expiracaoSweep';

/** An expiry exactly `dias` whole days (plus one second) ahead. */
const expiraEm = (dias: number) => AGORA_MS + dias * DIA_MS + 1000;

function sweep(db: FakeDb, logger = loggerEspiao().logger) {
  return sweepLojaIntegradaTokenExpiry(asDb(db), { increment, nowMs: AGORA_MS, logger });
}

function aviso(db: FakeDb, chave: string) {
  return db.ler(caminhoAviso(chave));
}

/**
 * An open import-stopped row, as the order poller raises it (step-3 PR 3-e):
 * written through the REAL `escreverAviso`, clocked by `relogioUs`.
 */
function avisarImportacaoParada(db: FakeDb, integracaoId: string, relogioUs: number) {
  return escreverAviso(
    asDb(db),
    {
      tipo: TIPO_AVISO.lojaIntegradaImportacaoParada,
      conta: integracaoId,
      severidade: SEVERIDADE_AVISO.critico,
      canal: CANAL_AVISO.lojaIntegrada,
      params: { loja: integracaoId, motivo: MOTIVO_IMPORTACAO_PARADA_LI.falhaTransitoria },
      urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build(integracaoId), campo: null },
      relogioEvento: relogioUs,
    },
    { increment, agoraUs: agoraUsDe({ nowMs: AGORA_MS - DIA_MS }) },
  );
}

/**
 * The stock sync's three rows of one conta (step 12), as its run will raise them under `on`:
 * written through the REAL `escreverAviso`, clocked by the run's start (`relogioUs`).
 */
async function avisosDeEstoque(
  db: FakeDb,
  integracaoId: string,
  relogioUs: number,
  nowMs: number,
): Promise<string[]> {
  const base = {
    conta: integracaoId,
    severidade: SEVERIDADE_AVISO.atencao,
    canal: CANAL_AVISO.lojaIntegrada,
    urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build(integracaoId), campo: null },
    relogioEvento: relogioUs,
  };
  const opts = { increment, agoraUs: agoraUsDe({ nowMs }) };
  const linhas = [
    await escreverAviso(
      asDb(db),
      {
        ...base,
        tipo: TIPO_AVISO.lojaIntegradaEstoqueSemErp,
        params: { loja: integracaoId, produtos: 2, amostra: 'p1, p2' },
      },
      opts,
    ),
    await escreverAviso(
      asDb(db),
      {
        ...base,
        tipo: TIPO_AVISO.lojaIntegradaEstoqueRecusado,
        entidade: 'p1',
        // A refusal links to the produto, not to the conta (the tipo's contract in `aviso.ts`).
        urlInterna: { rota: ROTAS_AVISO.produto.build('p1'), campo: null },
        params: { loja: integracaoId, produto: 'p1', idLi: '123456789', status: 422 },
      },
      opts,
    ),
    await escreverAviso(
      asDb(db),
      {
        ...base,
        tipo: TIPO_AVISO.lojaIntegradaEstoqueVinculo,
        entidade: MOTIVO_ESTOQUE_VINCULO_LI.duplicado,
        params: {
          loja: integracaoId,
          motivo: MOTIVO_ESTOQUE_VINCULO_LI.duplicado,
          produtos: 2,
          amostra: 'p3, p4',
        },
        motivo: MOTIVO_ESTOQUE_VINCULO_LI.duplicado,
      },
      opts,
    ),
  ];
  return linhas.map((l) => l.chave);
}

/**
 * The price sync's four rows of one conta (step 13), as its runs will raise them under `on`:
 * written through the REAL `escreverAviso`, clocked by the run's start (`relogioUs`).
 */
async function avisosDePreco(
  db: FakeDb,
  integracaoId: string,
  relogioUs: number,
  nowMs: number,
): Promise<string[]> {
  const base = {
    conta: integracaoId,
    severidade: SEVERIDADE_AVISO.atencao,
    canal: CANAL_AVISO.lojaIntegrada,
    urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build(integracaoId), campo: null },
    relogioEvento: relogioUs,
  };
  const opts = { increment, agoraUs: agoraUsDe({ nowMs }) };
  const linhas = [
    await escreverAviso(
      asDb(db),
      {
        ...base,
        tipo: TIPO_AVISO.lojaIntegradaPrecoSemErp,
        params: { loja: integracaoId, produtos: 2, ilegiveis: 1, amostra: 'p1, p2' },
      },
      opts,
    ),
    await escreverAviso(
      asDb(db),
      {
        ...base,
        tipo: TIPO_AVISO.lojaIntegradaPrecoRecusado,
        entidade: 'p1',
        // A refusal links to the produto, not to the conta (the tipo's contract in `aviso.ts`).
        urlInterna: { rota: ROTAS_AVISO.produto.build('p1'), campo: null },
        params: {
          loja: integracaoId,
          produto: 'p1',
          idLi: '123456789',
          motivo: MOTIVO_PRECO_RECUSADO_LI.recusado,
          status: 422,
        },
        motivo: MOTIVO_PRECO_RECUSADO_LI.recusado,
      },
      opts,
    ),
    await escreverAviso(
      asDb(db),
      {
        ...base,
        tipo: TIPO_AVISO.lojaIntegradaPrecoNaoBaixado,
        params: { loja: integracaoId, produtos: 3, baixadosNoErp: 1, amostra: 'p5' },
      },
      opts,
    ),
    await escreverAviso(
      asDb(db),
      {
        ...base,
        tipo: TIPO_AVISO.lojaIntegradaPrecoParado,
        entidade: MOTIVO_PRECO_PARADO_LI.naoConverge,
        params: {
          loja: integracaoId,
          motivo: MOTIVO_PRECO_PARADO_LI.naoConverge,
          produtos: 2,
          amostra: 'p3, p4',
        },
        motivo: MOTIVO_PRECO_PARADO_LI.naoConverge,
      },
      opts,
    ),
  ];
  return linhas.map((l) => l.chave);
}

describe('pass (a): the expiry threshold', () => {
  it('29 raises, 30 raises, 31 resolves', async () => {
    const db = new FakeDb();
    for (const [id, dias] of [
      ['d29', 29],
      ['d30', 30],
      ['d31', 31],
    ] as const) {
      seedConta(db, id);
      seedCredencial(db, id, { tokenExpiraEmMs: expiraEm(dias) });
    }
    // d31 had an open row from an earlier date: it must close.
    await avisarExpiracaoToken(
      asDb(db),
      { integracaoId: 'd31', lojaNome: 'x', tokenExpiraEmMs: expiraEm(10) },
      { increment, nowMs: AGORA_MS - DIA_MS },
    );

    const r = await sweep(db);
    expect(aviso(db, chaveExpiracao('d29'))).toMatchObject({
      resolvidoEm: null,
      params: { dias: 29 },
    });
    expect(aviso(db, chaveExpiracao('d30'))).toMatchObject({
      resolvidoEm: null,
      params: { dias: 30 },
    });
    expect(aviso(db, chaveExpiracao('d31'))).toMatchObject({ resolucaoMotivo: 'validade-em-dia' });
    expect(aviso(db, chaveExpiracao('d31'))?.resolvidoEm).not.toBeNull();
    expect(r.expiracao).toEqual({
      avisados: 2,
      resolvidos: 1,
      resultados: { criado: 2, repetido: 0, reaberto: 0, ignorado: 0 },
    });
    expect(r.erros).toEqual([]);
  });

  it('a token with NO expiry (null) is never warned about; a row its old date opened closes', async () => {
    const db = new FakeDb();
    seedConta(db, 'sem-validade');
    seedCredencial(db, 'sem-validade', { tokenExpiraEmMs: null });
    seedConta(db, 'sem-validade-nova');
    seedCredencial(db, 'sem-validade-nova', { tokenExpiraEmMs: null });
    // The first conta had a date before the operator switched it to "não expira".
    await avisarExpiracaoToken(
      asDb(db),
      { integracaoId: 'sem-validade', lojaNome: 'x', tokenExpiraEmMs: expiraEm(10) },
      { increment, nowMs: AGORA_MS - DIA_MS },
    );

    const r = await sweep(db);
    expect(aviso(db, chaveExpiracao('sem-validade'))).toMatchObject({
      resolucaoMotivo: 'token-sem-validade',
    });
    expect(aviso(db, chaveExpiracao('sem-validade'))?.resolvidoEm).not.toBeNull();
    const nova = aviso(db, chaveExpiracao('sem-validade-nova'));
    expect(nova === undefined || nova.resolvidoEm !== null).toBe(true);
    expect(r.expiracao).toEqual({
      avisados: 0,
      resolvidos: 1,
      resultados: { criado: 0, repetido: 0, reaberto: 0, ignorado: 0 },
    });
    expect(r.erros).toEqual([]);

    // A second tick changes nothing: the closed row stays closed.
    const r2 = await sweep(db);
    expect(r2.expiracao.avisados).toBe(0);
    expect(aviso(db, chaveExpiracao('sem-validade'))?.resolvidoEm).not.toBeNull();
  });

  it('an INACTIVE conta at 20 days raises (deactivation does not stop the clock)', async () => {
    const db = new FakeDb();
    seedConta(db, 'inativa', { ativo: false, nome: 'Loja Inativa' });
    seedCredencial(db, 'inativa', { tokenExpiraEmMs: expiraEm(20) });
    await sweep(db);
    expect(aviso(db, chaveExpiracao('inativa'))).toMatchObject({
      resolvidoEm: null,
      params: { loja: 'Loja Inativa', dias: 20 },
    });
  });

  it('a conta with NO credential and open rows ends with both resolved (credencial-removida)', async () => {
    const db = new FakeDb();
    seedConta(db, 'sem');
    await avisarExpiracaoToken(
      asDb(db),
      { integracaoId: 'sem', lojaNome: 'x', tokenExpiraEmMs: expiraEm(5) },
      { increment, nowMs: AGORA_MS },
    );
    await avisarReconexaoPendente(
      asDb(db),
      { integracaoId: 'sem', lojaNome: 'x', status: 401, relogioUs: 1 },
      { increment, nowMs: AGORA_MS },
    );
    const r = await sweep(db);
    expect(r.semCredencial).toBe(1);
    for (const chave of [chaveExpiracao('sem'), chaveReconexao('sem')]) {
      expect(aviso(db, chave)?.resolvidoEm).not.toBeNull();
      expect(aviso(db, chave)?.resolucaoMotivo).toBe('credencial-removida');
    }
    expect(r.expiracao.resolvidos).toBe(1);
    expect(r.reconexao.resolvidos).toBe(1);
    // The reconexão resolve is clocked by the credential read's readTime.
    expect(aviso(db, chaveReconexao('sem'))?.relogioEvento).toBeGreaterThan(1);
    expect(aviso(db, chaveExpiracao('sem'))?.relogioEvento).toBeNull();
  });

  it('⚠️ no credential at the read, then a token saved AND parked before the resolve: its row stays open', async () => {
    const db = new FakeDb();
    seedConta(db, 'x', { nome: 'Loja X' });
    // An open expiry row from an earlier token. Its clockless resolve is the
    // write the concurrent save + park lands right before — after the sweep
    // read "no credential", before it resolves the reconexão row.
    await avisarExpiracaoToken(
      asDb(db),
      { integracaoId: 'x', lojaNome: 'Loja X', tokenExpiraEmMs: expiraEm(5) },
      { increment, nowMs: AGORA_MS - DIA_MS },
    );
    let relogioDoPark = 0;
    db.antesDaProximaEscrita(caminhoAviso(chaveExpiracao('x')), async () => {
      const carimbo = seedCredencial(db, 'x', {
        reconexaoPendente: { desdeMs: AGORA_MS - 10, status: 401, refCredencial: 'a.1' },
      });
      relogioDoPark = relogioDoDocumentoUs(carimbo);
      await avisarReconexaoPendente(
        asDb(db),
        { integracaoId: 'x', lojaNome: 'Loja X', status: 401, relogioUs: relogioDoPark },
        { increment, nowMs: AGORA_MS },
      );
    });

    const r1 = await sweep(db);
    expect(r1.semCredencial).toBe(1);
    expect(r1.reconexao.resolvidos).toBe(0);
    expect(aviso(db, chaveReconexao('x'))).toMatchObject({
      resolvidoEm: null,
      relogioEvento: relogioDoPark,
    });

    // The next tick sees the park: the row is still the open one it raised.
    const r2 = await sweep(db);
    expect(r2.estacionadas).toBe(1);
    expect(aviso(db, chaveReconexao('x'))?.resolvidoEm).toBeNull();
  });
});

describe('pass (a): the reconexão aviso', () => {
  it('a parked conta raises at the credential commit time; a re-run writes nothing more', async () => {
    const db = new FakeDb();
    seedConta(db, 'parada', { nome: 'Loja Parada' });
    const carimbo = seedCredencial(db, 'parada', {
      reconexaoPendente: { desdeMs: AGORA_MS - 10, status: 403, refCredencial: 'a.1' },
    });
    const r1 = await sweep(db);
    expect(r1.estacionadas).toBe(1);
    expect(r1.reconexao.avisados).toBe(1);
    expect(aviso(db, chaveReconexao('parada'))).toMatchObject({
      resolvidoEm: null,
      severidade: 'critico',
      params: { loja: 'Loja Parada', status: 403 },
      relogioEvento: relogioDoDocumentoUs(carimbo),
    });
    const escritasAvisoAntes = db.escritasEm(caminhoAviso(chaveReconexao('parada'))).length;
    const r2 = await sweep(db);
    expect(r2.reconexao.avisados).toBe(0);
    expect(db.escritasEm(caminhoAviso(chaveReconexao('parada')))).toHaveLength(escritasAvisoAntes);
  });

  it('an UNPARKED conta resolves an open row, clocked by its credential commit time', async () => {
    const db = new FakeDb();
    seedConta(db, 'ok');
    await avisarReconexaoPendente(
      asDb(db),
      { integracaoId: 'ok', lojaNome: 'x', status: 401, relogioUs: 1 },
      { increment, nowMs: AGORA_MS },
    );
    const carimbo = seedCredencial(db, 'ok');
    const r = await sweep(db);
    expect(r.reconexao.resolvidos).toBe(1);
    expect(aviso(db, chaveReconexao('ok'))).toMatchObject({
      resolucaoMotivo: 'sem-reconexao-pendente',
      relogioEvento: relogioDoDocumentoUs(carimbo),
    });
  });
});

describe('pass (a): per-conta containment', () => {
  it('conta A corrupt: B at 20 days still gets its aviso, and A is in erros[] (paths only)', async () => {
    const db = new FakeDb();
    seedConta(db, 'a', { nome: 'A' });
    seedCredencial(db, 'a', { tokenExpiraEmMs: 'quebrado' });
    seedConta(db, 'b', { nome: 'B' });
    seedCredencial(db, 'b', { tokenExpiraEmMs: expiraEm(20) });
    const espiao = loggerEspiao();
    const r = await sweep(db, espiao.logger);
    expect(r.erros).toEqual([{ etapa: 'conta', id: 'a', erro: expect.any(String) as string }]);
    expect(r.erros[0]?.erro).toContain('tokenExpiraEmMs');
    expect(aviso(db, chaveExpiracao('b'))).toMatchObject({ resolvidoEm: null });
    expect(JSON.stringify([r, espiao.chamadas])).not.toContain(TOKEN_A);
  });

  it('a gRPC failure on one conta is contained too', async () => {
    const db = new FakeDb();
    seedConta(db, 'a');
    seedCredencial(db, 'a');
    seedConta(db, 'b');
    seedCredencial(db, 'b', { tokenExpiraEmMs: expiraEm(20) });
    db.falharLeitura(caminhoCredencial('a'), grpc(14, 'UNAVAILABLE'));
    const r = await sweep(db);
    expect(r.erros).toEqual([{ etapa: 'conta', id: 'a', erro: 'UNAVAILABLE' }]);
    expect(aviso(db, chaveExpiracao('b'))).toMatchObject({ resolvidoEm: null });
  });

  it('near-miss: an unclassified error is NOT contained — the tick fails loudly', async () => {
    const db = new FakeDb();
    seedConta(db, 'a');
    seedCredencial(db, 'a');
    db.falharLeitura(caminhoCredencial('a'), new TypeError('bug'));
    await expect(sweep(db)).rejects.toBeInstanceOf(TypeError);
  });
});

describe('pass (b): open rows of contas that no longer exist', () => {
  it('resolves a deleted conta’s rows as conta-removida, and leaves existing contas to pass (a)', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(20) });
    const nowAntes = { increment, nowMs: AGORA_MS - DIA_MS };
    // The deleted conta left two open rows behind.
    await avisarExpiracaoToken(
      asDb(db),
      { integracaoId: 'apagada', lojaNome: 'x', tokenExpiraEmMs: expiraEm(3) },
      nowAntes,
    );
    await avisarReconexaoPendente(
      asDb(db),
      { integracaoId: 'apagada', lojaNome: 'x', status: 401, relogioUs: 7 },
      nowAntes,
    );
    // A conta that is no longer tipo 3 counts as gone too.
    seedConta(db, 'virou-shopee', { tipo: 5 });
    await avisarExpiracaoToken(
      asDb(db),
      { integracaoId: 'virou-shopee', lojaNome: 'x', tokenExpiraEmMs: expiraEm(3) },
      nowAntes,
    );
    // Another canal's open row is never ours.
    db.seed(caminhoAviso('shopeePushDegradado'), {
      tipo: 'shopeePushDegradado',
      severidade: 'atencao',
      canal: 'shopee',
      params: {},
      criadoEm: AGORA_MS * 1000,
      atualizadoEm: AGORA_MS * 1000,
      ocorrencias: 1,
      resolvidoEm: null,
    });

    const r = await sweep(db);
    expect(r.orfaos).toEqual({ lidos: 5, paginas: 1, truncado: false, resolvidos: 3 });
    for (const chave of [
      chaveExpiracao('apagada'),
      chaveReconexao('apagada'),
      chaveExpiracao('virou-shopee'),
    ]) {
      expect(aviso(db, chave)?.resolucaoMotivo).toBe('conta-removida');
    }
    expect(aviso(db, chaveExpiracao('viva'))).toMatchObject({ resolvidoEm: null });
    expect(aviso(db, 'shopeePushDegradado')).toMatchObject({ resolvidoEm: null });
    // The page query is the declared (resolvidoEm ASC, criadoEm DESC) shape.
    expect(db.consultas.find((c) => c.colecao === 'avisos')).toEqual({
      colecao: 'avisos',
      filtros: [['resolvidoEm', '==', null]],
      ordens: [['criadoEm', 'desc']],
      limite: PAGINA_AVISOS_ABERTOS,
      apos: null,
    });
    expect(db.leituras).not.toContain(caminhoConta('apagada'));
  });

  it('⚠️ a conta created and parked AFTER the list was read keeps its open reconexão row', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(20) });
    // Pass (a)'s raise on `viva` is the write the new conta lands right before:
    // after the list was read, before pass (b) pages the open rows.
    let relogioDoPark = 0;
    db.antesDaProximaEscrita(caminhoAviso(chaveExpiracao('viva')), async () => {
      seedConta(db, 'nova', { nome: 'Loja Nova' });
      const carimbo = seedCredencial(db, 'nova', {
        reconexaoPendente: { desdeMs: AGORA_MS - 10, status: 401, refCredencial: 'a.1' },
      });
      relogioDoPark = relogioDoDocumentoUs(carimbo);
      await avisarReconexaoPendente(
        asDb(db),
        { integracaoId: 'nova', lojaNome: 'Loja Nova', status: 401, relogioUs: relogioDoPark },
        { increment, nowMs: AGORA_MS },
      );
    });

    const r1 = await sweep(db);
    expect(r1.contas).toBe(1);
    expect(r1.orfaos.resolvidos).toBe(0);
    expect(aviso(db, chaveReconexao('nova'))).toMatchObject({
      resolvidoEm: null,
      relogioEvento: relogioDoPark,
    });

    // The next tick lists it; the row is still open.
    const r2 = await sweep(db);
    expect(r2.contas).toBe(2);
    expect(r2.estacionadas).toBe(1);
    expect(aviso(db, chaveReconexao('nova'))?.resolvidoEm).toBeNull();
  });

  it('the step-3 import-stopped row: a LISTED conta’s stays open, an unlisted one’s is resolved CLOCKED', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(60) });
    await avisarImportacaoParada(db, 'viva', 5);
    await avisarImportacaoParada(db, 'apagada', 6);

    const r = await sweep(db);
    expect(r.orfaos.resolvidos).toBe(1);
    // The poller's row of a live conta is the poller's business, never this pass's.
    expect(aviso(db, chaveImportacaoParada('viva'))).toMatchObject({
      resolvidoEm: null,
      relogioEvento: 5,
    });
    // A gone conta's row is closed, stamped with the conta list's read time.
    const fechado = aviso(db, chaveImportacaoParada('apagada'));
    expect(fechado).toMatchObject({ resolucaoMotivo: 'conta-removida' });
    expect(fechado?.resolvidoEm).not.toBeNull();
    expect(Number(fechado?.relogioEvento)).toBeGreaterThan(6);
  });

  it('⚠️ the order-import tipos (many rows per conta): a LISTED conta’s rows stay open, an unlisted one’s are resolved', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(60) });
    const pedidoAviso = (conta: string, pedidoId: string) =>
      escreverAviso(
        asDb(db),
        {
          tipo: TIPO_AVISO.lojaIntegradaSituacaoDesconhecida,
          conta,
          entidade: pedidoId,
          severidade: SEVERIDADE_AVISO.atencao,
          canal: CANAL_AVISO.lojaIntegrada,
          params: { loja: conta, pedido: '1', codigo: 'x' },
          urlInterna: { rota: ROTAS_AVISO.pedido.build(pedidoId), campo: null },
          relogioEvento: 7,
        },
        { increment, agoraUs: agoraUsDe({ nowMs: AGORA_MS - DIA_MS }) },
      );
    const freteAviso = (conta: string) =>
      escreverAviso(
        asDb(db),
        {
          tipo: TIPO_AVISO.lojaIntegradaFreteNaoSuportado,
          conta,
          entidade: 'a'.repeat(64),
          severidade: SEVERIDADE_AVISO.atencao,
          canal: CANAL_AVISO.lojaIntegrada,
          params: { loja: conta, formaEnvio: 'x', chave: '1---X', motivo: 'alvo-ausente' },
          urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build(conta), campo: null },
          relogioEvento: 7,
        },
        { increment, agoraUs: agoraUsDe({ nowMs: AGORA_MS - DIA_MS }) },
      );
    const vivos = [
      (await pedidoAviso('viva', 'p-1')).chave,
      (await pedidoAviso('viva', 'p-2')).chave,
      (await freteAviso('viva')).chave,
    ];
    // A conta id that EXTENDS the live one is another conta: its prefix differs.
    const orfaos = [
      (await pedidoAviso('apagada', 'p-3')).chave,
      (await pedidoAviso('viva2', 'p-4')).chave,
      (await freteAviso('apagada')).chave,
    ];

    const r = await sweep(db);
    expect(r.orfaos.resolvidos).toBe(orfaos.length);
    for (const chave of vivos) expect(aviso(db, chave)?.resolvidoEm, chave).toBeNull();
    for (const chave of orfaos) {
      expect(aviso(db, chave), chave).toMatchObject({ resolucaoMotivo: 'conta-removida' });
    }
  });

  it('⚠️ the product import’s tipos (step 9): a LISTED conta’s three rows stay open, a gone conta’s are resolved', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(60) });
    const deps = { increment, nowMs: AGORA_MS - DIA_MS };
    /** The three rows of one conta, raised by an `aplicar` job that ended before the tick. */
    async function avisosDaImportacao(conta: string): Promise<string[]> {
      const job = {
        jobId: `job-${conta}`,
        integracaoId: conta,
        lojaNome: conta,
        modo: MODO_IMPORTACAO_LI.aplicar,
        fimMs: AGORA_MS - DIA_MS,
      };
      await sincronizarAvisoDePendenciasLi(
        asDb(db),
        { ...job, alvo: ALVO_IMPORTACAO_LI.todos, status: STATUS_IMPORTACAO_LI.concluido },
        { total: 1, porCodigo: { 'sem-sku': 1 } },
        deps,
      );
      await sincronizarAvisoDeRevisaoFiscalLi(asDb(db), { ...job, abertos: 2 }, deps);
      await avisarCategoriaSemVinculoLi(
        asDb(db),
        job,
        {
          categoriaLiId: 7,
          caminho: [7],
          produtos: 1,
          motivo: MOTIVO_CATEGORIA_SEM_VINCULO_LI.semVinculo,
        },
        deps,
      );
      return db
        .idsEm('avisos')
        .filter((id) => id.includes(`:${conta}`) && !id.includes(`:${conta}2`));
    }
    const vivos = await avisosDaImportacao('viva');
    const orfaos = await avisosDaImportacao('apagada');
    expect(vivos).toHaveLength(3);
    expect(orfaos).toHaveLength(3);

    const r = await sweep(db);
    expect(r.orfaos.resolvidos).toBe(3);
    for (const chave of vivos) expect(aviso(db, chave)?.resolvidoEm, chave).toBeNull();
    for (const chave of orfaos) {
      expect(aviso(db, chave), chave).toMatchObject({ resolucaoMotivo: 'conta-removida' });
    }
  });

  it('⚠️ the stock sync’s tipos (step 12): a LISTED conta’s three rows stay open, a gone conta’s are resolved', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(60) });
    const antes = AGORA_MS - DIA_MS;
    const vivos = await avisosDeEstoque(db, 'viva', agoraUsDe({ nowMs: antes }), antes);
    // A conta id that EXTENDS the live one is another conta: its prefix differs.
    const orfaos = [
      ...(await avisosDeEstoque(db, 'apagada', agoraUsDe({ nowMs: antes }), antes)),
      ...(await avisosDeEstoque(db, 'viva2', agoraUsDe({ nowMs: antes }), antes)),
    ];
    expect(vivos).toContain(chaveEstoqueSemErpLi('viva'));
    expect(new Set([...vivos, ...orfaos]).size).toBe(9);

    const r = await sweep(db);
    expect(r.orfaos.resolvidos).toBe(orfaos.length);
    for (const chave of vivos) expect(aviso(db, chave)?.resolvidoEm, chave).toBeNull();
    for (const chave of orfaos) {
      expect(aviso(db, chave), chave).toMatchObject({ resolucaoMotivo: 'conta-removida' });
    }
  });

  it('⚠️ a stock row raised AFTER the list was read (a brand-new conta) stays open', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(20) });
    // Pass (a)'s raise on `viva` is the write the new conta's reconcile lands right before.
    let novas: string[] = [];
    db.antesDaProximaEscrita(caminhoAviso(chaveExpiracao('viva')), async () => {
      seedConta(db, 'nova', { nome: 'Loja Nova' });
      novas = await avisosDeEstoque(db, 'nova', agoraUsDe({ nowMs: AGORA_MS }), AGORA_MS);
    });

    const r = await sweep(db);
    expect(r.contas).toBe(1);
    expect(r.orfaos.resolvidos).toBe(0);
    expect(novas).toHaveLength(3);
    for (const chave of novas) expect(aviso(db, chave)?.resolvidoEm, chave).toBeNull();
  });

  it('⚠️ the price sync’s tipos (step 13): a LISTED conta’s four rows stay open, a gone conta’s are resolved', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(60) });
    const antes = AGORA_MS - DIA_MS;
    const vivos = await avisosDePreco(db, 'viva', agoraUsDe({ nowMs: antes }), antes);
    // A conta id that EXTENDS the live one is another conta: its prefix differs.
    const orfaos = [
      ...(await avisosDePreco(db, 'apagada', agoraUsDe({ nowMs: antes }), antes)),
      ...(await avisosDePreco(db, 'viva2', agoraUsDe({ nowMs: antes }), antes)),
    ];
    expect(vivos).toContain(chavePrecoSemErpLi('viva'));
    expect(vivos).toContain(chavePrecoNaoBaixadoLi('viva'));
    expect(new Set([...vivos, ...orfaos]).size).toBe(12);

    const r = await sweep(db);
    expect(r.orfaos.resolvidos).toBe(orfaos.length);
    for (const chave of vivos) expect(aviso(db, chave)?.resolvidoEm, chave).toBeNull();
    for (const chave of orfaos) {
      expect(aviso(db, chave), chave).toMatchObject({ resolucaoMotivo: 'conta-removida' });
    }
  });

  it('⚠️ a price row raised AFTER the list was read (a brand-new conta) stays open', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(20) });
    // Pass (a)'s raise on `viva` is the write the new conta's reconcile lands right before.
    let novas: string[] = [];
    db.antesDaProximaEscrita(caminhoAviso(chaveExpiracao('viva')), async () => {
      seedConta(db, 'nova', { nome: 'Loja Nova' });
      novas = await avisosDePreco(db, 'nova', agoraUsDe({ nowMs: AGORA_MS }), AGORA_MS);
    });

    const r = await sweep(db);
    expect(r.contas).toBe(1);
    expect(r.orfaos.resolvidos).toBe(0);
    expect(novas).toHaveLength(4);
    for (const chave of novas) expect(aviso(db, chave)?.resolvidoEm, chave).toBeNull();
  });

  it('⚠️ a product-import row raised AFTER the list was read (a brand-new conta) stays open', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(20) });
    // Pass (a)'s raise on `viva` is the write the new conta's import job lands right before.
    db.antesDaProximaEscrita(caminhoAviso(chaveExpiracao('viva')), async () => {
      seedConta(db, 'nova', { nome: 'Loja Nova' });
      await sincronizarAvisoDeRevisaoFiscalLi(
        asDb(db),
        {
          jobId: 'job-nova',
          integracaoId: 'nova',
          lojaNome: 'Loja Nova',
          modo: MODO_IMPORTACAO_LI.aplicar,
          fimMs: AGORA_MS,
          abertos: 1,
        },
        { increment, nowMs: AGORA_MS },
      );
    });

    const r = await sweep(db);
    expect(r.contas).toBe(1);
    expect(r.orfaos.resolvidos).toBe(0);
    const abertas = db.idsEm('avisos').filter((id) => id.includes(':nova'));
    expect(abertas).toHaveLength(1);
    expect(aviso(db, abertas[0] ?? '')?.resolvidoEm).toBeNull();
  });

  it('⚠️ an import-stopped row raised AFTER the list was read (a brand-new conta) stays open', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(20) });
    // Pass (a)'s raise on `viva` is the write the new conta lands right before.
    let relogioDaCorrida = 0;
    db.antesDaProximaEscrita(caminhoAviso(chaveExpiracao('viva')), async () => {
      seedConta(db, 'nova', { nome: 'Loja Nova' });
      const carimbo = seedCredencial(db, 'nova');
      relogioDaCorrida = relogioDoDocumentoUs(carimbo);
      await avisarImportacaoParada(db, 'nova', relogioDaCorrida);
    });

    const r = await sweep(db);
    expect(r.contas).toBe(1);
    expect(r.orfaos.resolvidos).toBe(0);
    expect(aviso(db, chaveImportacaoParada('nova'))).toMatchObject({
      resolvidoEm: null,
      relogioEvento: relogioDaCorrida,
    });
  });

  it('⚠️ an order-import row raised AFTER the list was read (a brand-new conta) stays open until a tick that lists its conta', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(20) });
    // The order's own clock: a Loja Integrada stamp, a domain the list's readTime never meets.
    const relogioDoPedido = 7;
    const plano = {
      tipo: TIPO_AVISO.lojaIntegradaPedidoContestado,
      conta: 'nova',
      entidade: 'p-nova',
      severidade: SEVERIDADE_AVISO.atencao,
      canal: CANAL_AVISO.lojaIntegrada,
      params: { loja: 'Loja Nova', pedido: '1', motivo: 'devolvido-sem-retorno' },
      motivo: 'devolvido-sem-retorno',
      urlInterna: { rota: ROTAS_AVISO.pedido.build('p-nova'), campo: null },
      relogioEvento: relogioDoPedido,
    } as const;
    let chave = '';
    // Pass (a)'s raise on `viva` is the write the new conta's import lands right before.
    db.antesDaProximaEscrita(caminhoAviso(chaveExpiracao('viva')), async () => {
      seedConta(db, 'nova', { nome: 'Loja Nova' });
      ({ chave } = await escreverAviso(asDb(db), plano, {
        increment,
        agoraUs: agoraUsDe({ nowMs: AGORA_MS }),
      }));
    });

    const r = await sweep(db);
    expect(r.contas).toBe(1);
    expect(r.orfaos.resolvidos).toBe(0);
    expect(aviso(db, chave)).toMatchObject({ resolvidoEm: null, relogioEvento: relogioDoPedido });

    // The next tick lists the conta: the row is its own and stays open. A clockless close would
    // have kept the order's clock, and every equal-stamp re-raise would be dropped behind it.
    const r2 = await sweep(db);
    expect(r2.orfaos.resolvidos).toBe(0);
    expect(aviso(db, chave)?.resolvidoEm).toBeNull();
  });

  it('near-miss: a gone conta’s order-import row written BEFORE the list was read is resolved', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(60) });
    const { chave } = await escreverAviso(
      asDb(db),
      {
        tipo: TIPO_AVISO.lojaIntegradaPedidoHub,
        conta: 'apagada',
        entidade: 'p-1',
        severidade: SEVERIDADE_AVISO.atencao,
        canal: CANAL_AVISO.lojaIntegrada,
        params: { loja: 'x', pedido: '1' },
        urlInterna: { rota: ROTAS_AVISO.canalLojaIntegrada.build('apagada'), campo: null },
        relogioEvento: 7,
      },
      { increment, agoraUs: agoraUsDe({ nowMs: AGORA_MS - DIA_MS }) },
    );
    const r = await sweep(db);
    expect(r.orfaos.resolvidos).toBe(1);
    expect(aviso(db, chave)).toMatchObject({ resolucaoMotivo: 'conta-removida' });
  });

  it('a page boundary on an orphan it just RESOLVED: paging continues past it', async () => {
    const db = new FakeDb();
    const n = PAGINA_AVISOS_ABERTOS + 1;
    for (let i = 0; i < n; i += 1) {
      const chave = chaveExpiracao(`apagada-${String(i).padStart(5, '0')}`);
      db.seed(caminhoAviso(chave), {
        tipo: 'lojaIntegradaTokenExpirando',
        severidade: 'atencao',
        canal: 'lojaIntegrada',
        params: {},
        criadoEm: 1_000_000 + i,
        atualizadoEm: 1_000_000 + i,
        ocorrencias: 1,
        resolvidoEm: null,
        resolucaoMotivo: null,
        relogioEvento: null,
      });
    }
    const r = await sweep(db);
    expect(r.erros).toEqual([]);
    expect(r.orfaos).toEqual({ lidos: n, paginas: 2, truncado: false, resolvidos: n });
  });

  function seedAvisosDeOutroCanal(db: FakeDb, n: number): void {
    for (let i = 0; i < n; i += 1) {
      db.seed(caminhoAviso(`outro-${String(i).padStart(5, '0')}`), {
        tipo: 'shopeePushDegradado',
        canal: 'shopee',
        criadoEm: 1_000_000 + i,
        resolvidoEm: null,
      });
    }
  }

  it('pages with a document cursor and stops on a short page (truncado false)', async () => {
    const db = new FakeDb();
    seedAvisosDeOutroCanal(db, 450);
    const r = await sweep(db);
    expect(r.orfaos).toEqual({ lidos: 450, paginas: 3, truncado: false, resolvidos: 0 });
    const paginas = db.consultas.filter((c) => c.colecao === 'avisos');
    expect(paginas.map((c) => c.apos === null)).toEqual([true, false, false]);
  });

  it(`stops after ${String(MAX_PAGINAS_AVISOS_ABERTOS)} full pages and says truncado`, async () => {
    const db = new FakeDb();
    seedAvisosDeOutroCanal(db, PAGINA_AVISOS_ABERTOS * MAX_PAGINAS_AVISOS_ABERTOS + 1);
    const r = await sweep(db);
    expect(r.orfaos).toEqual({
      lidos: PAGINA_AVISOS_ABERTOS * MAX_PAGINAS_AVISOS_ABERTOS,
      paginas: MAX_PAGINAS_AVISOS_ABERTOS,
      truncado: true,
      resolvidos: 0,
    });
  });

  it('near-miss: a SHORT last page within the cap is not truncado', async () => {
    const db = new FakeDb();
    seedAvisosDeOutroCanal(db, PAGINA_AVISOS_ABERTOS * (MAX_PAGINAS_AVISOS_ABERTOS - 1) + 1);
    const r = await sweep(db);
    expect(r.orfaos.truncado).toBe(false);
    expect(r.orfaos.paginas).toBe(MAX_PAGINAS_AVISOS_ABERTOS);
  });

  it('a gRPC failure of the page query is contained; pass (a)’s work stands', async () => {
    const db = new FakeDb();
    seedConta(db, 'viva');
    seedCredencial(db, 'viva', { tokenExpiraEmMs: expiraEm(20) });
    db.falharConsulta('avisos', grpc(4, 'DEADLINE_EXCEEDED'));
    const r = await sweep(db);
    expect(r.erros).toEqual([{ etapa: 'orfaos', id: 'consulta', erro: 'DEADLINE_EXCEEDED' }]);
    expect(r.expiracao.avisados).toBe(1);
  });
});
