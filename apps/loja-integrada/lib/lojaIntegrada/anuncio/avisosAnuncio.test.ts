/**
 * `avisosAnuncio.ts` (master plan step 11): the listing job's ONE aviso tipo — its key, its params,
 * its severity, and who may raise or close an open row. The REAL `escreverAviso` and
 * `resolverAviso` run against the fake Firestore. Invented ids only.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  ACAO_ANUNCIO_LI,
  type AcaoAnuncioLi,
  CAMPO_PRODUTO_LI,
  CANAL_AVISO,
  CODIGO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  TIPO_AVISO,
  mensagemAnuncioLi,
} from '@delfrance/schemas';

import { relogioDoAnuncioUs } from '../avisos/avisos';
import { sweepLojaIntegradaTokenExpiry } from '../conta/expiracaoSweep';
import { FakeDb, asDb, increment } from '../testing/fakeDb';
import { AGORA_MS, caminhoAviso, seedConta, seedCredencial } from '../testing/fixtures';
import {
  MOTIVO_RESOLUCAO_ANUNCIO_LI,
  avisarFimDoAnuncioLi,
  chaveDoAvisoAnuncioLi,
} from './avisosAnuncio';
import type { FimAnuncioLi } from './estadoAnuncio';

const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
const CAMINHO = caminhoAviso(chaveDoAvisoAnuncioLi(CONTA, RAIZ));
const E = ESTADO_ANUNCIO_LI;
const A = ACAO_ANUNCIO_LI;

type ErroFim = Extract<FimAnuncioLi, { estado: 'erro' }>;

const naoRespondeu = (acao: AcaoAnuncioLi): ErroFim => ({
  estado: E.erro,
  fatos: [],
  notas: [],
  problemas: [],
  codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
  params: { acao },
});
const perdido: ErroFim = {
  estado: E.erro,
  fatos: [],
  notas: [],
  problemas: [],
  codigo: CODIGO_ANUNCIO_LI.dadoPerdido,
  params: { rotulo: 'SKU-A', campo: CAMPO_PRODUTO_LI.descricao },
};
const concluido: FimAnuncioLi = { estado: E.concluido, fatos: [], notas: [] };

function logger() {
  return { warn: vi.fn<(msg: string, meta?: Record<string, unknown>) => void>() };
}

function fim(db: FakeDb, acao: AcaoAnuncioLi, f: FimAnuncioLi, agoraMs = AGORA_MS, log = logger()) {
  return avisarFimDoAnuncioLi(
    asDb(db),
    { contaId: CONTA, loja: 'Loja 1', produtoId: RAIZ, acao, fim: f, agoraMs },
    { increment, logger: log },
  );
}

const aberto = (db: FakeDb) => {
  const row = db.ler(CAMINHO);
  return row !== undefined && row.resolvidoEm == null;
};

describe('the raise', () => {
  it('one row per conta and ROOT produto, linked to the produto, clocked by the end', async () => {
    const db = new FakeDb();
    expect(await fim(db, A.pausar, naoRespondeu(A.pausar))).toBe('levantado');
    expect(chaveDoAvisoAnuncioLi(CONTA, RAIZ)).toBe(`lojaIntegradaAnuncio:${CONTA}:${RAIZ}`);
    expect(chaveDoAvisoAnuncioLi(CONTA, 'prod-outro')).not.toBe(chaveDoAvisoAnuncioLi(CONTA, RAIZ));
    expect(db.ler(CAMINHO)).toMatchObject({
      tipo: TIPO_AVISO.lojaIntegradaAnuncio,
      canal: CANAL_AVISO.lojaIntegrada,
      severidade: SEVERIDADE_AVISO.atencao,
      motivo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
      relogioEvento: relogioDoAnuncioUs(AGORA_MS),
      urlInterna: { rota: ROTAS_AVISO.produto.build(RAIZ), campo: null },
      params: {
        loja: 'Loja 1',
        produto: RAIZ,
        acao: A.pausar,
        codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
        mensagem: mensagemAnuncioLi(CODIGO_ANUNCIO_LI.lojaNaoRespondeu, { acao: A.pausar }),
      },
    });
  });

  it.each([
    ['dado-perdido', SEVERIDADE_AVISO.critico, perdido],
    [
      'criacao-incerta',
      SEVERIDADE_AVISO.critico,
      {
        ...naoRespondeu(A.enviar),
        codigo: CODIGO_ANUNCIO_LI.criacaoIncerta,
        params: { sku: 'SKU-A' },
      },
    ],
    // NEAR-MISS: a store that did not answer lost nothing.
    ['loja-nao-respondeu', SEVERIDADE_AVISO.atencao, naoRespondeu(A.enviar)],
  ] as const)('`%s` is %s', async (_codigo, severidade, f) => {
    const db = new FakeDb();
    await fim(db, A.enviar, f);
    expect(db.ler(CAMINHO)?.severidade).toBe(severidade);
  });

  it('`simulado` reads and writes nothing', async () => {
    const db = new FakeDb();
    db.falharLeitura(CAMINHO, new Error('avisosAnuncio.test: nenhuma leitura'));
    const simulado: FimAnuncioLi = { estado: E.simulado, fatos: [], notas: [] };
    expect(await fim(db, A.pausar, simulado)).toBe('nada');
    expect(db.escritas).toHaveLength(0);
  });
});

describe('who may touch an open row', () => {
  it('an Enviar error overwrites a status row; a status error overwrites a status row', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 2);
    expect(await fim(db, A.reativar, naoRespondeu(A.reativar), AGORA_MS - 1)).toBe('levantado');
    expect(db.ler(CAMINHO)?.params).toMatchObject({ acao: A.reativar });
    expect(await fim(db, A.enviar, naoRespondeu(A.enviar))).toBe('levantado');
    expect(db.ler(CAMINHO)?.params).toMatchObject({ acao: A.enviar });
  });

  it.each([
    ['an Enviar raised it', A.enviar, naoRespondeu(A.enviar)],
    ['it says a value was lost', A.pausar, perdido],
  ] as const)(
    '⚠️ a status error never overwrites a row when %s: kept, one line, no write',
    async (_caso, quem, f) => {
      const db = new FakeDb();
      await fim(db, quem, f, AGORA_MS - 1);
      const antes = db.escritas.length;
      const log = logger();
      expect(await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS, log)).toBe('mantido');
      expect(db.escritas).toHaveLength(antes);
      expect(db.ler(CAMINHO)?.params).toMatchObject({ acao: quem, codigo: f.codigo });
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn.mock.calls[0]?.[0]).toBe('[loja-integrada/anuncio] aviso-mantido');
    },
  );

  it('an Enviar that ends well closes any open row, a lost value included', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, perdido, AGORA_MS - 1);
    expect(await fim(db, A.enviar, concluido)).toBe('resolvido');
    expect(db.ler(CAMINHO)).toMatchObject({ resolucaoMotivo: MOTIVO_RESOLUCAO_ANUNCIO_LI });
  });

  it('a Reativar that ends well closes a Pausar’s `loja-nao-respondeu` row', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    expect(await fim(db, A.reativar, concluido)).toBe('resolvido');
    expect(aberto(db)).toBe(false);
  });

  it.each([
    ['a lost value', A.pausar, perdido],
    ['an Enviar’s row', A.enviar, naoRespondeu(A.enviar)],
  ] as const)('⚠️ a Pausar that ends well does NOT close %s', async (_caso, quem, f) => {
    const db = new FakeDb();
    await fim(db, quem, f, AGORA_MS - 1);
    expect(await fim(db, A.pausar, concluido)).toBe('nada');
    expect(aberto(db)).toBe(true);
  });

  it('a Pausar error raises over a Reativar’s row; a Pausar that ends well closes a Reativar’s row', async () => {
    const db = new FakeDb();
    await fim(db, A.reativar, naoRespondeu(A.reativar), AGORA_MS - 2);
    expect(await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1)).toBe('levantado');
    expect(db.ler(CAMINHO)?.params).toMatchObject({ acao: A.pausar });

    const outro = new FakeDb();
    await fim(outro, A.reativar, naoRespondeu(A.reativar), AGORA_MS - 1);
    expect(await fim(outro, A.pausar, concluido)).toBe('resolvido');
    expect(aberto(outro)).toBe(false);
  });

  it.each([
    ['an Enviar raised it', A.enviar, naoRespondeu(A.enviar)],
    ['it says a value was lost', A.pausar, perdido],
  ] as const)('a Reativar neither overwrites nor closes a row when %s', async (_caso, quem, f) => {
    const db = new FakeDb();
    await fim(db, quem, f, AGORA_MS - 1);
    const antes = db.escritas.length;
    expect(await fim(db, A.reativar, naoRespondeu(A.reativar), AGORA_MS)).toBe('mantido');
    expect(await fim(db, A.reativar, concluido, AGORA_MS)).toBe('nada');
    expect(db.escritas).toHaveLength(antes);
    expect(db.ler(CAMINHO)?.params).toMatchObject({ acao: quem, codigo: f.codigo });
    expect(aberto(db)).toBe(true);
  });

  it.each([
    ['no params at all', undefined],
    ['params that are not an object', null],
    ['an action and no code', { acao: A.pausar }],
  ] as const)(
    '⚠️ an open row with %s is kept by a status job: an error, one line; a success, nothing',
    async (_caso, params) => {
      const db = new FakeDb();
      await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 2);
      const { params: _escritos, ...resto } = db.ler(CAMINHO) ?? {};
      db.seed(CAMINHO, params === undefined ? resto : { ...resto, params });
      const antes = db.escritas.length;
      const log = logger();
      expect(await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1, log)).toBe('mantido');
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(await fim(db, A.reativar, concluido)).toBe('nada');
      expect(db.escritas).toHaveLength(antes);
      expect(aberto(db)).toBe(true);
    },
  );

  it('an end that finds no open row writes nothing', async () => {
    const db = new FakeDb();
    expect(await fim(db, A.enviar, concluido)).toBe('nada');
    expect(db.escritas).toHaveLength(0);
  });
});

describe('the orphan pass', () => {
  it('closes the row of a conta that is gone, and keeps a live conta’s', async () => {
    const db = new FakeDb();
    seedConta(db, CONTA);
    seedCredencial(db, CONTA, { tokenExpiraEmMs: AGORA_MS + 20 * 24 * 60 * 60 * 1000 });
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 1);
    await avisarFimDoAnuncioLi(
      asDb(db),
      {
        contaId: 'conta-2',
        loja: 'conta-2',
        produtoId: RAIZ,
        acao: A.enviar,
        fim: naoRespondeu(A.enviar),
        agoraMs: AGORA_MS - 1,
      },
      { increment },
    );
    const orfa = caminhoAviso(chaveDoAvisoAnuncioLi('conta-2', RAIZ));
    const r = await sweepLojaIntegradaTokenExpiry(asDb(db), {
      increment,
      nowMs: AGORA_MS,
      logger: { warn: () => undefined },
    });
    expect(r.orfaos.resolvidos).toBe(1);
    expect(db.ler(orfa)).toMatchObject({ resolucaoMotivo: 'conta-removida' });
    expect(aberto(db)).toBe(true);
  });
});
