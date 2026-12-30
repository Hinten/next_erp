/**
 * What an "Atualizar preços" request is doing, decided from the stored facts at each read: every
 * situation, its near-misses, and the counts that must always add up to their total.
 */
import { describe, expect, it } from 'vitest';
import {
  type AtualizacaoPrecoLiDoc,
  CAUSA_DESCARTE_PRECO_LI,
  type ContagemEnvioPrecoLi,
  andamentoAtualizacaoPrecoLiSchema,
  atualizacaoPrecoLiSchema,
  contagemEnvioPrecoLiSchema,
  expiraEmApos,
} from '@delfrance/schemas';

import { FakeDb, asDb } from '../testing/fakeDb';
import { janelaPrecoLi } from './agendadorPreco';
import { chaveContagemEnvioPrecoLi } from './andamentoPrecoLi';
import { idExecucaoPrecoLi } from './atualizacaoPrecoLi';
import {
  SILENCIO_PARADA_PRECO_LI_MS,
  lerAndamentoAtualizacaoPrecoLi,
  situarAtualizacaoPrecoLi,
} from './situacaoPrecoLi';

const T0 = Date.UTC(2027, 0, 15, 15, 0);
const MIN = 60_000;
const ID = idExecucaoPrecoLi({ contaId: 'C1', permitirBaixar: false, agoraMs: T0 });
const expiraEm = expiraEmApos(T0, 30);

const doc = (over: Partial<AtualizacaoPrecoLiDoc> = {}): AtualizacaoPrecoLiDoc =>
  atualizacaoPrecoLiSchema.parse({ contaId: 'C1', pedidoEmMs: T0, expiraEm, ...over });
const contagem = (over: Partial<ContagemEnvioPrecoLi> = {}): ContagemEnvioPrecoLi =>
  contagemEnvioPrecoLiSchema.parse({ contaId: 'C1', atualizadaEmMs: T0, expiraEm, ...over });

function situar(
  run: Partial<AtualizacaoPrecoLiDoc>,
  o: { readonly aposMs?: number; readonly contagem?: Partial<ContagemEnvioPrecoLi> } = {},
) {
  const r = situarAtualizacaoPrecoLi({
    execucaoId: ID,
    pedido: doc(run),
    run: doc(run),
    contagem: o.contagem === undefined ? null : contagem(o.contagem),
    agoraMs: T0 + (o.aposMs ?? MIN),
  });
  // Every answer is one the wire accepts, and its parts add up.
  expect(andamentoAtualizacaoPrecoLiSchema.parse(r)).toEqual(r);
  if (r.envios !== null) {
    const { total, previstoAteMs: _p, ...partes } = r.envios;
    expect(Object.values(partes).reduce((a, b) => a + b, 0)).toBe(total);
  }
  return r;
}

const LENDO = { iniciadaEmMs: T0, atualizadaEmMs: T0, etapa: 'loja', variacoes: 100 } as const;
const ENVIANDO = { ...LENDO, etapa: 'fila', aEnviar: 10, enfileirados: 4 } as const;
const ENCERRADA = { ...ENVIANDO, etapa: 'fim', enfileirados: 10, concluidaEmMs: T0 } as const;
const ALEM = SILENCIO_PARADA_PRECO_LI_MS + 1;

describe('waiting and dropped', () => {
  it('recorded and not begun ⇒ aguardando; for longer than the silence ⇒ parada', () => {
    expect(situar({}).situacao).toBe('aguardando');
    expect(situar({}, { aposMs: SILENCIO_PARADA_PRECO_LI_MS }).situacao).toBe('aguardando');
    expect(situar({}, { aposMs: ALEM })).toMatchObject({
      situacao: 'parada',
      motivoParada: 'nao-comecou',
    });
  });

  it.each(['outra-execucao', 'preco-inativo', 'conta-fora-da-execucao'] as const)(
    'dropped for %s ⇒ descartada with its cause, at once and for good',
    (descarteCausa) => {
      for (const aposMs of [MIN, ALEM]) {
        expect(situar({ descarteCausa }, { aposMs })).toMatchObject({
          situacao: 'descartada',
          causaDescarte: descarteCausa,
        });
      }
    },
  );

  it('⚠️ NEAR-MISS: a drop said AFTER the run began (its first task delivered again) hides nothing', () => {
    expect(
      situar({ ...ENCERRADA, descarteCausa: CAUSA_DESCARTE_PRECO_LI.outraExecucao }),
    ).toMatchObject({
      situacao: 'enviando',
      causaDescarte: null,
    });
  });
});

describe('reading', () => {
  it('no total yet ⇒ lendo, with the counts of variações and NO sends', () => {
    const r = situar({ ...LENDO, variacoesLidas: 40 });
    expect(r).toMatchObject({ situacao: 'lendo', envios: null });
    expect(r.leitura).toMatchObject({ variacoes: 100, lidas: 40 });
  });

  it.each([
    ['silent past the limit', {}, ALEM],
    ['released after a failure', { falhouEmMs: T0 }, MIN],
    ['ended without ever queueing', { concluidaEmMs: T0, interrompida: true }, MIN],
  ] as const)('%s ⇒ parada, never "done"', (_c, over, aposMs) => {
    expect(situar({ ...LENDO, ...over }, { aposMs })).toMatchObject({
      situacao: 'parada',
      motivoParada: 'conferencia-parou',
    });
  });
});

describe('sending', () => {
  it('⭐ the total is fixed and in preços: results, given up on and pending add up to it', () => {
    const r = situar({ ...ENVIANDO, naoEnfileirados: 1 }, { contagem: { enviados: 2, iguais: 1 } });
    expect(r.situacao).toBe('enviando');
    expect(r.envios).toMatchObject({
      total: 10,
      enviados: 2,
      iguais: 1,
      naoEnfileirados: 1,
      pendentes: 6,
    });
  });

  it('every send with an outcome ⇒ concluida, whatever each outcome was', () => {
    const r = situar(ENCERRADA, {
      contagem: {
        enviados: 5,
        iguais: 1,
        naoBaixados: 1,
        variacaoSuspeita: 1,
        pulados: 1,
        falhas: 1,
      },
      aposMs: ALEM,
    });
    expect(r).toMatchObject({ situacao: 'concluida', envios: { pendentes: 0, total: 10 } });
  });

  it('nothing to send ⇒ concluida with a zero total', () => {
    expect(situar({ ...ENCERRADA, aEnviar: 0, enfileirados: 0 })).toMatchObject({
      situacao: 'concluida',
      envios: { total: 0 },
    });
  });

  it('the run died while queueing: what never got to the queue is said, and the queued ones are awaited', () => {
    const r = situar({ ...ENVIANDO, falhouEmMs: T0 }, { contagem: { enviados: 3 } });
    expect(r).toMatchObject({ situacao: 'enviando', interrompida: true });
    expect(r.envios).toMatchObject({ naoEnfileirados: 6, pendentes: 1 });
  });

  it('⚠️ a result ahead of its checkpoint still adds up; one past the total raises it, never a negative', () => {
    expect(situar(ENVIANDO, { contagem: { enviados: 6 } }).envios).toMatchObject({ pendentes: 4 });
    expect(situar(ENCERRADA, { contagem: { enviados: 11 } }).envios).toMatchObject({
      total: 11,
      pendentes: 0,
    });
  });

  it('⭐ the end foreseen is the last scheduled send, and moves later only when the sends run behind it', () => {
    const run = {
      ...ENCERRADA,
      aEnviar: 2000,
      enfileirados: 2000,
      ultimoEnvioPrevistoMs: T0 + 300 * MIN,
    };
    const previsto = (aposMs: number, enviados: number) =>
      situar(run, { aposMs, contagem: { enviados } }).envios?.previstoAteMs;
    expect(previsto(60 * MIN, 500)).toBe(T0 + 300 * MIN);
    // 1 000 still to go, one every 8 s, from now.
    expect(previsto(290 * MIN, 1000)).toBe(T0 + 290 * MIN + 8_000_000);
    expect(previsto(400 * MIN, 2000)).toBe(T0 + 300 * MIN);
    // NEAR MISS: nothing scheduled yet is no estimate, however many are pending.
    expect(
      situar({ ...run, ultimoEnvioPrevistoMs: null }, { aposMs: MIN }).envios?.previstoAteMs,
    ).toBeNull();
  });

  it('⚠️ the conferência ending says nothing of the sends: all queued and none answered is "enviando"', () => {
    const run = {
      ...ENCERRADA,
      aEnviar: 2000,
      enfileirados: 2000,
      ultimoEnvioPrevistoMs: T0 + 300 * MIN,
    };
    expect(situar(run, { aposMs: 60 * MIN })).toMatchObject({
      situacao: 'enviando',
      envios: { total: 2000, enviados: 0, pendentes: 2000 },
    });
  });

  it('⭐ a queue due hours from now is not a stall; silence past the last due send is — and a late result revives it', () => {
    const previsto = { ...ENCERRADA, ultimoEnvioPrevistoMs: T0 + 180 * MIN };
    expect(situar(previsto, { aposMs: 120 * MIN }).situacao).toBe('enviando');
    expect(situar(previsto, { aposMs: 180 * MIN + ALEM })).toMatchObject({
      situacao: 'parada',
      motivoParada: 'envios-sem-resultado',
    });
    expect(
      situar(previsto, {
        aposMs: 180 * MIN + ALEM,
        contagem: { enviados: 1, atualizadaEmMs: T0 + 180 * MIN + ALEM - MIN },
      }).situacao,
    ).toBe('enviando');
  });
});

describe('the read', () => {
  const caminho = (id: string) => `atualizacoesPrecoLojaIntegrada/${id}`;
  const ler = (db: FakeDb, execucaoId: string | null, contaId = 'C1') =>
    lerAndamentoAtualizacaoPrecoLi(asDb(db), { contaId, execucaoId, agoraMs: T0 + 2 * MIN });
  const SEGUNDO = idExecucaoPrecoLi({ contaId: 'C1', permitirBaixar: false, agoraMs: T0 + MIN });

  it('by id: the request and its counter, two documents, no query, no write', async () => {
    const db = new FakeDb();
    db.seed(caminho(ID), doc(ENCERRADA));
    const chave = chaveContagemEnvioPrecoLi({ contaId: 'C1', janela: janelaPrecoLi(T0) });
    db.seed(`contagensEnvioPrecoLojaIntegrada/${chave}`, contagem({ enviados: 3 }));
    expect(await ler(db, ID)).toMatchObject({ execucaoId: ID, envios: { enviados: 3, total: 10 } });
    expect(db.leituras).toHaveLength(2);
    expect(db.consultas).toEqual([]);
    expect(db.escritas).toEqual([]);
  });

  it('with no id: the conta’s NEWEST request; another conta’s newer one is not it', async () => {
    const db = new FakeDb();
    db.seed(caminho(ID), doc());
    db.seed(caminho(SEGUNDO), doc({ pedidoEmMs: T0 + MIN }));
    const deC2 = idExecucaoPrecoLi({ contaId: 'C2', permitirBaixar: false, agoraMs: T0 + 5 * MIN });
    db.seed(caminho(deC2), { ...doc({ pedidoEmMs: T0 + 5 * MIN }), contaId: 'C2' });
    expect((await ler(db, null))?.execucaoId).toBe(SEGUNDO);
  });

  it('⭐ two clicks, one run: the second request shows the run that serves it, under its own id', async () => {
    const db = new FakeDb();
    db.seed(caminho(ID), doc({ ...LENDO, variacoesLidas: 7 }));
    db.seed(caminho(SEGUNDO), doc({ pedidoEmMs: T0 + MIN, atendidaPorExecucaoId: ID }));
    expect(await ler(db, SEGUNDO)).toMatchObject({
      execucaoId: SEGUNDO,
      situacao: 'lendo',
      pedidoEmMs: T0 + MIN,
      leitura: { lidas: 7 },
    });
  });

  it('nothing recorded, and another conta’s request, are the same `null`', async () => {
    const db = new FakeDb();
    expect(await ler(db, null)).toBeNull();
    expect(await ler(db, ID)).toBeNull();
    db.seed(caminho(ID), doc());
    expect(await ler(db, ID, 'C2')).toBeNull();
  });
});
