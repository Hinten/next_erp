/**
 * `avisosAnuncio.ts` (master plan step 11): the listing job's TWO aviso tipos — the Enviar's row and
 * the Pausar's or Reativar's — their keys, params and severity, and who may raise or close each. The
 * REAL `escreverAviso` and `resolverAviso` run against the fake Firestore. Invented ids only.
 */
import { describe, expect, it, vi } from 'vitest';
import { avisoCollection } from '@delfrance/data/admin/collections';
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
import { FakeDb, asDb, grpc, increment } from '../testing/fakeDb';
import { AGORA_MS, caminhoAviso, seedConta, seedCredencial } from '../testing/fixtures';
import {
  MOTIVO_RESOLUCAO_ANUNCIO_LI,
  avisarFimDoAnuncioLi,
  chaveDoAvisoAnuncioLi,
  chaveDoAvisoStatusAnuncioLi,
  fecharAvisosDoAnuncioLi,
} from './avisosAnuncio';
import { type FimAnuncioLi, mensagemDoErroLi } from './estadoAnuncio';

const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
/** The Enviar's row. */
const CAMINHO = caminhoAviso(chaveDoAvisoAnuncioLi(CONTA, RAIZ));
/** The Pausar's and the Reativar's row. */
const CAMINHO_STATUS = caminhoAviso(chaveDoAvisoStatusAnuncioLi(CONTA, RAIZ));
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
const perdidoPeso: ErroFim = {
  ...perdido,
  params: { rotulo: 'SKU-A', campo: CAMPO_PRODUTO_LI.peso },
};
const credencial: ErroFim = {
  estado: E.erro,
  fatos: [],
  notas: [],
  problemas: [],
  codigo: CODIGO_ANUNCIO_LI.credencial,
  params: { conta: 'Loja 1' },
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

/** The params a job's error end stores. */
const paramsDe = (acao: AcaoAnuncioLi, f: ErroFim) => ({
  loja: 'Loja 1',
  produto: RAIZ,
  acao,
  codigo: f.codigo,
  mensagem: mensagemDoErroLi(acao, f),
});

const aberto = (db: FakeDb, caminho: string) => {
  const row = db.ler(caminho);
  return row !== undefined && row.resolvidoEm == null;
};

const falha = () => new Error('avisosAnuncio.test: nenhuma leitura');

describe('the raise', () => {
  it('the Enviar row: one row per conta and ROOT produto, linked to the produto, clocked by the end', async () => {
    const db = new FakeDb();
    expect(await fim(db, A.enviar, naoRespondeu(A.enviar))).toBe('levantado');
    expect(chaveDoAvisoAnuncioLi(CONTA, RAIZ)).toBe(`lojaIntegradaAnuncio:${CONTA}:${RAIZ}`);
    expect(chaveDoAvisoAnuncioLi(CONTA, 'prod-outro')).not.toBe(chaveDoAvisoAnuncioLi(CONTA, RAIZ));
    expect(db.ler(CAMINHO)).toMatchObject({
      tipo: TIPO_AVISO.lojaIntegradaAnuncio,
      canal: CANAL_AVISO.lojaIntegrada,
      severidade: SEVERIDADE_AVISO.atencao,
      motivo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
      relogioEvento: relogioDoAnuncioUs(AGORA_MS),
      urlInterna: { rota: ROTAS_AVISO.produto.build(RAIZ), campo: null },
    });
    expect(db.ler(CAMINHO)?.params).toEqual({
      loja: 'Loja 1',
      produto: RAIZ,
      acao: A.enviar,
      codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
      mensagem: mensagemAnuncioLi(CODIGO_ANUNCIO_LI.lojaNaoRespondeu, { acao: A.enviar }),
    });
    expect(db.ler(CAMINHO_STATUS)).toBeUndefined();
  });

  it('the status row: its own tipo and key, the same link, canal, params and clock', async () => {
    const db = new FakeDb();
    expect(await fim(db, A.pausar, naoRespondeu(A.pausar))).toBe('levantado');
    const status = chaveDoAvisoStatusAnuncioLi(CONTA, RAIZ);
    expect(status).toBe(`lojaIntegradaAnuncioStatus:${CONTA}:${RAIZ}`);
    expect(status).not.toBe(chaveDoAvisoAnuncioLi(CONTA, RAIZ));
    expect(chaveDoAvisoStatusAnuncioLi(CONTA, 'prod-outro')).not.toBe(status);
    expect(chaveDoAvisoStatusAnuncioLi('conta-2', RAIZ)).not.toBe(status);
    const row = db.ler(CAMINHO_STATUS);
    expect(row).toMatchObject({
      tipo: TIPO_AVISO.lojaIntegradaAnuncioStatus,
      canal: CANAL_AVISO.lojaIntegrada,
      severidade: SEVERIDADE_AVISO.atencao,
      motivo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
      relogioEvento: relogioDoAnuncioUs(AGORA_MS),
    });
    expect(row?.urlInterna).toEqual({ rota: ROTAS_AVISO.produto.build(RAIZ), campo: null });
    expect(row?.params).toEqual(paramsDe(A.pausar, naoRespondeu(A.pausar)));
    expect(db.ler(CAMINHO)).toBeUndefined();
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

  it.each([
    ['a Pausar’s `dado-perdido`', SEVERIDADE_AVISO.critico, A.pausar, perdido],
    // NEAR-MISS: a refused credential lost nothing.
    ['a Reativar’s `credencial`', SEVERIDADE_AVISO.atencao, A.reativar, credencial],
  ] as const)('on the status row %s is %s', async (_caso, severidade, acao, f) => {
    const db = new FakeDb();
    await fim(db, acao, f);
    expect(db.ler(CAMINHO_STATUS)?.severidade).toBe(severidade);
  });

  it('`simulado` reads and writes nothing', async () => {
    const db = new FakeDb();
    db.falharLeitura(CAMINHO_STATUS, falha());
    const simulado: FimAnuncioLi = { estado: E.simulado, fatos: [], notas: [] };
    expect(await fim(db, A.pausar, simulado)).toBe('nada');
    expect(db.escritas).toHaveLength(0);
  });

  it.each([A.enviar, A.pausar, A.reativar])(
    '`simulado` of %s reads and writes neither row',
    async (acao) => {
      const db = new FakeDb();
      db.falharLeitura(CAMINHO, falha());
      db.falharLeitura(CAMINHO_STATUS, falha());
      const simulado: FimAnuncioLi = { estado: E.simulado, fatos: [], notas: [] };
      expect(await fim(db, acao, simulado)).toBe('nada');
      expect(db.leituras).toEqual([]);
      expect(db.escritas).toHaveLength(0);
    },
  );
});

describe('who may touch an open row', () => {
  it('an Enviar that ends well closes any open row, a lost value included', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, perdido, AGORA_MS - 1);
    expect(await fim(db, A.enviar, concluido)).toBe('resolvido');
    expect(db.ler(CAMINHO_STATUS)).toMatchObject({ resolucaoMotivo: MOTIVO_RESOLUCAO_ANUNCIO_LI });
  });

  it('a Reativar that ends well closes a Pausar’s `loja-nao-respondeu` row', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    expect(await fim(db, A.reativar, concluido)).toBe('resolvido');
    expect(aberto(db, CAMINHO_STATUS)).toBe(false);
  });

  it.each([
    ['a lost value', A.pausar, perdido, CAMINHO_STATUS],
    ['an Enviar’s row', A.enviar, naoRespondeu(A.enviar), CAMINHO],
  ] as const)('⚠️ a Pausar that ends well does NOT close %s', async (_caso, quem, f, caminho) => {
    const db = new FakeDb();
    await fim(db, quem, f, AGORA_MS - 1);
    expect(await fim(db, A.pausar, concluido)).toBe('nada');
    expect(aberto(db, caminho)).toBe(true);
  });

  it('a Pausar error raises over a Reativar’s row; a Pausar that ends well closes a Reativar’s row', async () => {
    const db = new FakeDb();
    await fim(db, A.reativar, naoRespondeu(A.reativar), AGORA_MS - 2);
    expect(await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1)).toBe('levantado');
    expect(db.ler(CAMINHO_STATUS)?.params).toMatchObject({ acao: A.pausar });

    const outro = new FakeDb();
    await fim(outro, A.reativar, naoRespondeu(A.reativar), AGORA_MS - 1);
    expect(await fim(outro, A.pausar, concluido)).toBe('resolvido');
    expect(aberto(outro, CAMINHO_STATUS)).toBe(false);
  });

  it('a Reativar neither overwrites nor closes an Enviar’s row: its error and its success are its own row’s', async () => {
    const db = new FakeDb();
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 1);
    const antes = db.ler(CAMINHO);
    expect(await fim(db, A.reativar, naoRespondeu(A.reativar), AGORA_MS)).toBe('levantado');
    expect(await fim(db, A.reativar, concluido, AGORA_MS + 1)).toBe('resolvido');
    expect(db.escritasEm(CAMINHO)).toHaveLength(1);
    expect(db.ler(CAMINHO)).toEqual(antes);
    expect(aberto(db, CAMINHO)).toBe(true);
    expect(aberto(db, CAMINHO_STATUS)).toBe(false);
  });

  it('a Reativar neither overwrites nor closes a lost value: its error raises it again as it stands, its success writes nothing', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, perdido, AGORA_MS - 1);
    expect(await fim(db, A.reativar, naoRespondeu(A.reativar), AGORA_MS)).toBe('mantido');
    const depois = db.escritas.length;
    expect(await fim(db, A.reativar, concluido, AGORA_MS + 1)).toBe('nada');
    expect(db.escritas).toHaveLength(depois);
    expect(db.ler(CAMINHO_STATUS)?.params).toEqual(paramsDe(A.pausar, perdido));
    expect(aberto(db, CAMINHO_STATUS)).toBe(true);
    expect(db.ler(CAMINHO)).toBeUndefined();
  });

  it('an end that finds no open row writes nothing', async () => {
    const db = new FakeDb();
    expect(await fim(db, A.enviar, concluido)).toBe('nada');
    expect(db.escritas).toHaveLength(0);
  });
});

describe('the Enviar row', () => {
  it('an Enviar error raises its own row and never reads or writes the status row', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 2);
    const status = db.ler(CAMINHO_STATUS);
    db.falharLeitura(CAMINHO_STATUS, falha());
    expect(await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 1)).toBe('levantado');
    expect(db.ler(CAMINHO)?.params).toEqual(paramsDe(A.enviar, naoRespondeu(A.enviar)));
    expect(db.escritasEm(CAMINHO_STATUS)).toHaveLength(1);
    expect(db.ler(CAMINHO_STATUS)).toEqual(status);
  });

  it('an Enviar error overwrites its own open row', async () => {
    const db = new FakeDb();
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 1);
    expect(await fim(db, A.enviar, credencial)).toBe('levantado');
    expect(db.ler(CAMINHO)?.params).toEqual(paramsDe(A.enviar, credencial));
    expect(db.ler(CAMINHO)?.motivo).toBe(CODIGO_ANUNCIO_LI.credencial);
  });

  it('an Enviar that ends well closes both rows, a loss on the status row included', async () => {
    const db = new FakeDb();
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 2);
    await fim(db, A.pausar, perdido, AGORA_MS - 1);
    expect(db.ler(CAMINHO_STATUS)?.severidade).toBe(SEVERIDADE_AVISO.critico);
    expect(await fim(db, A.enviar, concluido)).toBe('resolvido');
    for (const caminho of [CAMINHO, CAMINHO_STATUS]) {
      expect(db.ler(caminho), caminho).toMatchObject({
        resolucaoMotivo: MOTIVO_RESOLUCAO_ANUNCIO_LI,
        relogioEvento: relogioDoAnuncioUs(AGORA_MS),
      });
      expect(aberto(db, caminho), caminho).toBe(false);
    }
  });

  it('an Enviar that ends well with only one row open closes it, and seeds nothing on the other key', async () => {
    const soStatus = new FakeDb();
    await fim(soStatus, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    expect(await fim(soStatus, A.enviar, concluido)).toBe('resolvido');
    expect(aberto(soStatus, CAMINHO_STATUS)).toBe(false);
    expect(soStatus.ler(CAMINHO)).toBeUndefined();

    // NEAR-MISS: only the Enviar's row open.
    const soEnviar = new FakeDb();
    await fim(soEnviar, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 1);
    expect(await fim(soEnviar, A.enviar, concluido)).toBe('resolvido');
    expect(aberto(soEnviar, CAMINHO)).toBe(false);
    expect(soEnviar.ler(CAMINHO_STATUS)).toBeUndefined();
  });

  it('NEAR-MISS: a resolved row is not resolved again', async () => {
    const db = new FakeDb();
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 3);
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 3);
    expect(await fim(db, A.enviar, concluido, AGORA_MS - 2)).toBe('resolvido');
    const antes = db.escritas.length;
    expect(await fim(db, A.enviar, concluido)).toBe('nada');
    expect(db.escritas).toHaveLength(antes);
  });

  it('⚠️ a status failure newer than the Enviar’s end stays open; an older one is closed', async () => {
    const novo = new FakeDb();
    await fim(novo, A.pausar, naoRespondeu(A.pausar), AGORA_MS + 1);
    expect(await fim(novo, A.enviar, concluido)).toBe('nada');
    expect(novo.escritasEm(CAMINHO_STATUS)).toHaveLength(1);
    expect(aberto(novo, CAMINHO_STATUS)).toBe(true);

    const velho = new FakeDb();
    await fim(velho, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    expect(await fim(velho, A.enviar, concluido)).toBe('resolvido');
    expect(aberto(velho, CAMINHO_STATUS)).toBe(false);
  });

  it('⚠️ a failure closing the Enviar row is thrown before the status row is tried', async () => {
    const db = new FakeDb();
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 2);
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    const indisponivel = grpc(14, 'indisponivel');
    db.falharEscrita(CAMINHO, indisponivel);
    await expect(fim(db, A.enviar, concluido)).rejects.toBe(indisponivel);
    expect(db.escritasEm(CAMINHO_STATUS)).toHaveLength(1);
    expect(aberto(db, CAMINHO_STATUS)).toBe(true);

    // NEAR-MISS: the failure on the status row comes after the Enviar row closed.
    const outro = new FakeDb();
    await fim(outro, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 2);
    await fim(outro, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    outro.falharEscrita(CAMINHO_STATUS, indisponivel);
    await expect(fim(outro, A.enviar, concluido)).rejects.toBe(indisponivel);
    expect(aberto(outro, CAMINHO)).toBe(false);
    expect(aberto(outro, CAMINHO_STATUS)).toBe(true);
  });
});

describe('the status row', () => {
  it('a Pausar that ends well closes it with the job’s reason', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    expect(await fim(db, A.pausar, concluido)).toBe('resolvido');
    expect(db.ler(CAMINHO_STATUS)).toMatchObject({ resolucaoMotivo: MOTIVO_RESOLUCAO_ANUNCIO_LI });
  });

  it('swept while a Reativar closed it ⇒ stored closed, with the action that closed it', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    // The sweep lands between "is it open" and the read the close decides on.
    db.antesDaProximaLeitura(CAMINHO_STATUS, () => undefined);
    db.antesDaProximaLeitura(CAMINHO_STATUS, async () => {
      await avisoCollection.docRef(asDb(db), {}, chaveDoAvisoStatusAnuncioLi(CONTA, RAIZ)).delete();
    });
    await fim(db, A.reativar, concluido);
    expect(aberto(db, CAMINHO_STATUS)).toBe(false);
    expect(db.ler(CAMINHO_STATUS)?.params).toEqual({
      loja: 'Loja 1',
      produto: RAIZ,
      acao: A.reativar,
    });
  });

  it('a status error overwrites a status row that lost nothing', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 2);
    expect(await fim(db, A.reativar, credencial, AGORA_MS - 1)).toBe('levantado');
    expect(db.ler(CAMINHO_STATUS)?.params).toEqual(paramsDe(A.reativar, credencial));

    // A lost value overwrites it too, and the row turns critico.
    expect(await fim(db, A.pausar, perdido)).toBe('levantado');
    expect(db.ler(CAMINHO_STATUS)?.params).toEqual(paramsDe(A.pausar, perdido));
    expect(db.ler(CAMINHO_STATUS)?.severidade).toBe(SEVERIDADE_AVISO.critico);
  });

  it.each([A.pausar, A.reativar])('⚠️ a %s that ends well never closes a loss', async (acao) => {
    const db = new FakeDb();
    await fim(db, A.pausar, perdido, AGORA_MS - 1);
    const antes = db.escritasEm(CAMINHO_STATUS).length;
    expect(await fim(db, acao, concluido)).toBe('nada');
    expect(db.escritasEm(CAMINHO_STATUS)).toHaveLength(antes);
    expect(aberto(db, CAMINHO_STATUS)).toBe(true);
  });

  it.each([
    ['a Reativar’s `loja-nao-respondeu`', A.reativar, naoRespondeu(A.reativar)],
    ['a Pausar’s `credencial`', A.pausar, credencial],
  ] as const)(
    '⚠️ a later status failure keeps a loss: %s raises it again as it stands, critico, nothing logged',
    async (_caso, acao, f) => {
      const db = new FakeDb();
      await fim(db, A.pausar, perdido, AGORA_MS - 1);
      const antes = db.ler(CAMINHO_STATUS);
      const log = logger();
      expect(await fim(db, acao, f, AGORA_MS, log)).toBe('mantido');
      const row = db.ler(CAMINHO_STATUS);
      expect(row?.params).toEqual(antes?.params);
      expect(row).toMatchObject({
        motivo: CODIGO_ANUNCIO_LI.dadoPerdido,
        severidade: SEVERIDADE_AVISO.critico,
        ocorrencias: 2,
        relogioEvento: relogioDoAnuncioUs(AGORA_MS),
        resolvidoEm: null,
      });
      // A repeat, not a reopen: it does not read as unread again.
      expect(row?.criadoEm).toBe(antes?.criadoEm);
      const ultima = db.escritasEm(CAMINHO_STATUS).at(-1)?.dados ?? {};
      expect(Object.hasOwn(ultima, 'params')).toBe(false);
      expect(Object.hasOwn(ultima, 'motivo')).toBe(false);
      expect(log.warn).not.toHaveBeenCalled();
      expect(db.escritasEm(CAMINHO)).toEqual([]);
    },
  );

  it('a later status loss keeps the older loss’s text, critico', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, perdido, AGORA_MS - 1);
    expect(await fim(db, A.reativar, perdidoPeso)).toBe('mantido');
    expect(db.ler(CAMINHO_STATUS)?.params).toEqual(paramsDe(A.pausar, perdido));
    expect(db.ler(CAMINHO_STATUS)).toMatchObject({
      severidade: SEVERIDADE_AVISO.critico,
      ocorrencias: 2,
    });
  });

  it.each([
    ['no params at all', undefined],
    ['params that are not an object', null],
    ['an action and no code', { acao: A.pausar }],
    ['a code that is not text', { acao: A.pausar, codigo: 1 }],
    ['an Enviar’s action', { acao: A.enviar, codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu }],
  ] as const)(
    '⚠️ an open status row with %s: an error keeps it as it stands at critico, a success leaves it, only an Enviar closes it',
    async (_caso, params) => {
      const db = new FakeDb();
      await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 2);
      const { params: _escritos, ...resto } = db.ler(CAMINHO_STATUS) ?? {};
      db.seed(CAMINHO_STATUS, params === undefined ? resto : { ...resto, params });
      const guardados = () => {
        const row = db.ler(CAMINHO_STATUS) ?? {};
        if (params === undefined) expect(Object.hasOwn(row, 'params')).toBe(false);
        else expect(row.params).toEqual(params);
      };

      expect(await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1)).toBe('mantido');
      guardados();
      expect(db.ler(CAMINHO_STATUS)?.severidade).toBe(SEVERIDADE_AVISO.critico);
      const antes = db.escritas.length;
      expect(await fim(db, A.reativar, concluido)).toBe('nada');
      expect(db.escritas).toHaveLength(antes);
      expect(aberto(db, CAMINHO_STATUS)).toBe(true);
      expect(await fim(db, A.pausar, perdido, AGORA_MS + 1)).toBe('mantido');
      guardados();
      expect(await fim(db, A.enviar, concluido, AGORA_MS + 2)).toBe('resolvido');
      expect(aberto(db, CAMINHO_STATUS)).toBe(false);
    },
  );

  it.each([A.pausar, A.reativar])(
    'a %s error over an open Enviar row raises its own row; the Enviar row is never read or written',
    async (acao) => {
      const db = new FakeDb();
      await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 2);
      db.falharLeitura(CAMINHO, falha());
      expect(await fim(db, acao, naoRespondeu(acao), AGORA_MS - 1)).toBe('levantado');
      expect(db.ler(CAMINHO_STATUS)?.params).toEqual(paramsDe(acao, naoRespondeu(acao)));
      expect(await fim(db, acao, concluido)).toBe('resolvido');
      expect(aberto(db, CAMINHO_STATUS)).toBe(false);
      expect(db.escritasEm(CAMINHO)).toHaveLength(1);
      expect(aberto(db, CAMINHO)).toBe(true);
    },
  );

  it('a resolved status row is reopened by a later status error; a success does not resolve it again', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 2);
    expect(await fim(db, A.reativar, concluido, AGORA_MS - 1)).toBe('resolvido');
    const criadoEm = db.ler(CAMINHO_STATUS)?.criadoEm;
    expect(await fim(db, A.pausar, naoRespondeu(A.pausar))).toBe('levantado');
    expect(db.ler(CAMINHO_STATUS)?.resolvidoEm ?? null).toBeNull();
    expect(db.ler(CAMINHO_STATUS)?.criadoEm).not.toBe(criadoEm);

    // NEAR-MISS: a success over a resolved row writes nothing.
    const outro = new FakeDb();
    await fim(outro, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 2);
    await fim(outro, A.reativar, concluido, AGORA_MS - 1);
    const antes = outro.escritas.length;
    expect(await fim(outro, A.reativar, concluido)).toBe('nada');
    expect(outro.escritas).toHaveLength(antes);
  });

  // NEAR-MISS, above: the same rows still OPEN are raised again as they stand, critico.
  it.each([
    ['a loss', false],
    ['params that do not read', true],
  ] as const)(
    '⚠️ a status row with %s that an Enviar closed: a later status failure reopens it with its own text, atencao',
    async (_caso, semParams) => {
      const db = new FakeDb();
      await fim(db, A.pausar, perdido, AGORA_MS - 2);
      if (semParams) {
        const { params: _escritos, ...resto } = db.ler(CAMINHO_STATUS) ?? {};
        db.seed(CAMINHO_STATUS, resto);
      }
      expect(await fim(db, A.enviar, concluido, AGORA_MS - 1)).toBe('resolvido');
      const criadoEm = db.ler(CAMINHO_STATUS)?.criadoEm;
      expect(await fim(db, A.reativar, naoRespondeu(A.reativar))).toBe('levantado');
      const row = db.ler(CAMINHO_STATUS);
      expect(row?.params).toEqual(paramsDe(A.reativar, naoRespondeu(A.reativar)));
      expect(row?.motivo).toBe(CODIGO_ANUNCIO_LI.lojaNaoRespondeu);
      expect(row?.severidade).toBe(SEVERIDADE_AVISO.atencao);
      expect(row?.resolvidoEm ?? null).toBeNull();
      expect(row?.criadoEm).not.toBe(criadoEm);
    },
  );

  it('NEAR-MISS: a status end that finds no status row writes nothing', async () => {
    const db = new FakeDb();
    expect(await fim(db, A.pausar, concluido)).toBe('nada');
    expect(await fim(db, A.reativar, concluido)).toBe('nada');
    expect(db.escritas).toHaveLength(0);
    expect(db.ler(CAMINHO_STATUS)).toBeUndefined();
    expect(db.ler(CAMINHO)).toBeUndefined();
  });
});

describe('the unlink of the family', () => {
  const desvincular = (db: FakeDb, over: Partial<{ contaId: string; agoraMs: number }> = {}) =>
    fecharAvisosDoAnuncioLi(asDb(db), {
      contaId: CONTA,
      loja: 'Loja 1',
      produtoId: RAIZ,
      agoraMs: AGORA_MS,
      ...over,
    });

  it('closes both rows, a loss included, with a reason of its own and what they say kept', async () => {
    const db = new FakeDb();
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 2);
    await fim(db, A.pausar, perdido, AGORA_MS - 1);
    expect(await desvincular(db)).toBe(2);
    for (const caminho of [CAMINHO, CAMINHO_STATUS]) {
      expect(aberto(db, caminho), caminho).toBe(false);
      expect(db.ler(caminho), caminho).toMatchObject({
        resolucaoMotivo: 'anuncio-desvinculado',
        relogioEvento: relogioDoAnuncioUs(AGORA_MS),
      });
    }
    expect(db.ler(CAMINHO)?.params).toEqual(paramsDe(A.enviar, naoRespondeu(A.enviar)));
    expect(db.ler(CAMINHO_STATUS)?.params).toEqual(paramsDe(A.pausar, perdido));
  });

  it('closes a status row whose params do not read', async () => {
    const db = new FakeDb();
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    db.seed(CAMINHO_STATUS, { ...db.ler(CAMINHO_STATUS), params: null });
    expect(await desvincular(db)).toBe(1);
    expect(aberto(db, CAMINHO_STATUS)).toBe(false);
  });

  it('NEAR-MISS: no open row ⇒ none created, and one already closed keeps its reason', async () => {
    const db = new FakeDb();
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 3);
    await fim(db, A.enviar, concluido, AGORA_MS - 2);
    const antes = db.escritas.length;
    expect(await desvincular(db)).toBe(0);
    expect(db.escritas).toHaveLength(antes);
    expect(db.ler(CAMINHO)).toMatchObject({ resolucaoMotivo: MOTIVO_RESOLUCAO_ANUNCIO_LI });
    expect(db.ler(CAMINHO_STATUS)).toBeUndefined();
  });

  it('NEAR-MISS: another conta’s rows of the same produto stay open', async () => {
    const db = new FakeDb();
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 1);
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    expect(await desvincular(db, { contaId: 'conta-2' })).toBe(0);
    expect([aberto(db, CAMINHO), aberto(db, CAMINHO_STATUS)]).toEqual([true, true]);
  });

  it('NEAR-MISS: a row raised after the clock given stays open and is not counted; an older one closes', async () => {
    const db = new FakeDb();
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS + 1);
    await fim(db, A.pausar, naoRespondeu(A.pausar), AGORA_MS - 1);
    expect(await desvincular(db)).toBe(1);
    expect([aberto(db, CAMINHO), aberto(db, CAMINHO_STATUS)]).toEqual([true, false]);
  });
});

describe('the orphan pass', () => {
  const sweep = (db: FakeDb) =>
    sweepLojaIntegradaTokenExpiry(asDb(db), {
      increment,
      nowMs: AGORA_MS,
      logger: { warn: () => undefined },
    });
  const listarConta = (db: FakeDb) => {
    seedConta(db, CONTA);
    seedCredencial(db, CONTA, { tokenExpiraEmMs: AGORA_MS + 20 * 24 * 60 * 60 * 1000 });
  };
  const raise = (db: FakeDb, contaId: string, acao: AcaoAnuncioLi) =>
    avisarFimDoAnuncioLi(
      asDb(db),
      {
        contaId,
        loja: contaId,
        produtoId: RAIZ,
        acao,
        fim: naoRespondeu(acao),
        agoraMs: AGORA_MS - 1,
      },
      { increment },
    );

  it('closes the row of a conta that is gone, and keeps a live conta’s', async () => {
    const db = new FakeDb();
    listarConta(db);
    await fim(db, A.enviar, naoRespondeu(A.enviar), AGORA_MS - 1);
    await raise(db, 'conta-2', A.enviar);
    const orfa = caminhoAviso(chaveDoAvisoAnuncioLi('conta-2', RAIZ));
    const r = await sweep(db);
    expect(r.orfaos.resolvidos).toBe(1);
    expect(db.ler(orfa)).toMatchObject({ resolucaoMotivo: 'conta-removida' });
    expect(aberto(db, CAMINHO)).toBe(true);
  });

  it('⚠️ both tipos: a LISTED conta’s two rows stay open, a gone conta’s and an extended id’s are resolved', async () => {
    const db = new FakeDb();
    listarConta(db);
    for (const conta of [CONTA, 'conta-2', 'conta-12']) {
      await raise(db, conta, A.enviar);
      await raise(db, conta, A.pausar);
    }
    const r = await sweep(db);
    expect(r.orfaos.resolvidos).toBe(4);
    expect(aberto(db, CAMINHO)).toBe(true);
    expect(aberto(db, CAMINHO_STATUS)).toBe(true);
    for (const conta of ['conta-2', 'conta-12']) {
      for (const chave of [
        chaveDoAvisoAnuncioLi(conta, RAIZ),
        chaveDoAvisoStatusAnuncioLi(conta, RAIZ),
      ]) {
        expect(db.ler(caminhoAviso(chave)), chave).toMatchObject({
          resolucaoMotivo: 'conta-removida',
        });
      }
    }
  });
});
