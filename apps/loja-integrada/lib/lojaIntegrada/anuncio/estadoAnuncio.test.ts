/**
 * Every write a listing dispatch makes to its document (master plan step 11), against the fake
 * Firestore and its precondition model: what lands, what a lost reply is, and who wins a race.
 * Every value is invented.
 */
import { describe, expect, it } from 'vitest';
import { anuncioLojaIntegradaCollection } from '@delfrance/data/admin/collections';
import {
  ACAO_ANUNCIO_LI,
  type AcaoAnuncioLi,
  CODIGO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  anuncioLojaIntegradaSchema,
} from '@delfrance/schemas';

import { type DocData, FakeDb, asDb, grpc } from '../testing/fakeDb';
import { AGORA_MS } from '../testing/fixtures';
import {
  type BrutoAnuncioLi,
  type FatoAnuncioLi,
  type FimAnuncioLi,
  type ProblemaAnuncioLi,
  LiAnuncioConcorrenteError,
  LiReservaPerdidaError,
  MAX_NOTAS_ANUNCIO_LI,
  PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS,
  type PosseAnuncioLi,
  carimbarLi,
  checkpointLi,
  decisaoSemFatosLi,
  decisoesDoFimLi,
  emAndamentoAnuncioLi,
  encerrarLi,
  gravarFichaLi,
  gravarInicioAnuncioLi,
  lerAnuncioLi,
  marcaDoBrutoLi,
  materializarFatosLi,
  mesclarFatosLi,
  mesclarNotasLi,
  reservarLi,
} from './estadoAnuncio';

const CONTA = 'conta-1';
const RAIZ = 'prod-pai';
const CAMINHO = `anunciosLojaIntegrada/${CONTA}:${RAIZ}`;
const relogio = { agoraMs: () => AGORA_MS };

function docAnuncio(over: DocData = {}): DocData {
  return {
    contaId: CONTA,
    produtoId: RAIZ,
    acao: 'pausar',
    estado: 'executando',
    execucao: 'exec-1',
    seq: 2,
    pausas: 0,
    despacho: 'despacho-anterior',
    passo: { produtoId: RAIZ, etapa: 'pausar', pausas: 0 },
    atualizadoEm: AGORA_MS - 1_000,
    ...over,
  };
}

function entrada(despacho: string, idLi = 500): DocData {
  return {
    idLi,
    resumo: { ecoados: {}, enviados: {}, tinhaPreco: true, estoqueGerenciado: true },
    vezes: 1,
    despacho,
    em: AGORA_MS,
  };
}

function montar(over: DocData = {}) {
  const db = new FakeDb();
  db.seed(CAMINHO, docAnuncio(over));
  return db;
}

async function posseDe(db: FakeDb, despacho = 'despacho-novo'): Promise<PosseAnuncioLi> {
  const l = await lerAnuncioLi(asDb(db), CONTA, RAIZ);
  if (l.kind === 'ausente') throw new TypeError('posseDe: ausente');
  return {
    contaId: CONTA,
    produtoId: RAIZ,
    execucao: 'exec-1',
    seq: 2,
    despacho,
    versao: l.versao,
    bruto: l.bruto,
    marca: marcaDoBrutoLi(l.bruto),
    reservado: [],
  };
}

/** Another writer's write on the document, as a whole stored replacement. */
function escreverPorFora(db: FakeDb, over: DocData) {
  db.seed(CAMINHO, { ...db.ler(CAMINHO), ...over });
}

const reserva = (despacho: string): FatoAnuncioLi => ({
  mapa: 'emEscrita',
  produtoId: RAIZ,
  por: entrada(despacho),
});

const proximoPasso = (bruto: BrutoAnuncioLi) => ({
  seq: (bruto.seq as number) + 1,
  passo: { produtoId: RAIZ, etapa: 'pausar', pausas: 0 },
});

describe('lerAnuncioLi', () => {
  it('absent, parsed with its updateTime, and unparseable kept raw with its version', async () => {
    const db = new FakeDb();
    expect(await lerAnuncioLi(asDb(db), CONTA, RAIZ)).toEqual({ kind: 'ausente' });
    const carimbo = db.seed(CAMINHO, docAnuncio());
    const lido = await lerAnuncioLi(asDb(db), CONTA, RAIZ);
    expect(lido.kind).toBe('lido');
    if (lido.kind === 'lido') expect(lido.versao).toEqual(carimbo);
    db.seed(CAMINHO, docAnuncio({ passo: 'quebrado' }));
    const ilegivel = await lerAnuncioLi(asDb(db), CONTA, RAIZ);
    expect(ilegivel.kind).toBe('ilegivel');
    if (ilegivel.kind === 'ilegivel') {
      expect(ilegivel.bruto.passo).toBe('quebrado');
      expect(ilegivel.cabecalho?.execucao).toBe('exec-1');
    }
  });

  it('⚠️ NEAR-MISS: a document whose stored key is another produto’s never reads `lido`', async () => {
    const db = montar({ produtoId: 'prod-outro' });
    const l = await lerAnuncioLi(asDb(db), CONTA, RAIZ);
    expect(l.kind).toBe('ilegivel');
    if (l.kind === 'ilegivel') expect(l.cabecalho).toBeNull();
  });
});

describe('materializarFatosLi', () => {
  const bruto = {
    emEscrita: { [RAIZ]: entrada('despacho-1'), 'prod-filho': entrada('despacho-1', 501) },
    intencao: { produtoId: RAIZ, sku: 'SKU-A', execucao: 'exec-1', despacho: 'despacho-1', em: 1 },
  };

  it('`por` sets the entry; the output is the WHOLE map, rebuilt from the stored one', () => {
    const saida = materializarFatosLi(bruto, [
      { mapa: 'ocultos', produtoId: RAIZ, por: 500 },
      { mapa: 'emEscrita', produtoId: 'prod-x', por: entrada('despacho-2', 502) },
    ]);
    expect(saida.ocultos).toEqual({ [RAIZ]: 500 });
    expect(Object.keys(saida.emEscrita as object).sort()).toEqual(['prod-filho', RAIZ, 'prod-x']);
  });

  it('`tirar` removes the judged value, and a whole field becomes null', () => {
    const saida = materializarFatosLi(bruto, [
      { mapa: 'emEscrita', produtoId: RAIZ, tirar: entrada('despacho-1') },
      { campo: 'intencao', tirar: bruto.intencao },
    ]);
    expect(saida.emEscrita).toEqual({ 'prod-filho': entrada('despacho-1', 501) });
    expect(saida.intencao).toBeNull();
  });

  it('⚠️ NEAR-MISS: a `tirar` of an entry another dispatch replaced keeps it, field untouched', () => {
    const saida = materializarFatosLi(bruto, [
      { mapa: 'emEscrita', produtoId: RAIZ, tirar: entrada('despacho-outro') },
      { campo: 'intencao', tirar: { ...bruto.intencao, despacho: 'despacho-outro' } },
    ]);
    expect(saida).toEqual({});
  });
});

describe('materializarFatosLi, a field fact that names the value it replaces', () => {
  /** A photo record of store product 500, in phase `fase`. */
  const registro = (fase: string, em = AGORA_MS): DocData => ({
    idLi: 500,
    fase,
    totalFotos: 1,
    lista: [{ arquivoId: 'arq-1', tabela: false }],
    novas: [],
    recusadas: [],
    antigas: [],
    emEnvio: null,
    naLoja: [],
    em,
  });

  it('EQUAL: the stored value equals `antes` (keys in another order too) ⇒ it lands', () => {
    const guardado = registro('completa');
    const reordenado = Object.fromEntries(Object.entries(guardado).reverse());
    const saida = materializarFatosLi({ fotos: guardado }, [
      { campo: 'fotos', por: registro('enviando'), antes: reordenado },
    ]);
    expect(saida).toEqual({ fotos: registro('enviando') });
  });

  it('⚠️ NEAR-MISS: the stored value moved (one stamp apart) ⇒ the field is untouched', () => {
    const saida = materializarFatosLi({ fotos: registro('completa', AGORA_MS + 1) }, [
      { campo: 'fotos', por: registro('enviando'), antes: registro('completa') },
    ]);
    expect(saida).toEqual({});
  });

  it('an absent field reads as `null`: `antes: null` lands, a record expected there does not', () => {
    expect(
      materializarFatosLi({}, [{ campo: 'fotos', por: registro('enviando'), antes: null }]),
    ).toEqual({ fotos: registro('enviando') });
    expect(
      materializarFatosLi({}, [
        { campo: 'fotos', por: registro('enviando'), antes: registro('completa') },
      ]),
    ).toEqual({});
  });

  it('facts chain in one call: the second compares with what the first set', () => {
    const saida = materializarFatosLi({ fotos: null }, [
      { campo: 'fotos', por: registro('enviando'), antes: null },
      { campo: 'fotos', por: registro('completa'), antes: registro('enviando') },
    ]);
    expect(saida).toEqual({ fotos: registro('completa') });
  });

  it('a `por` without `antes` lands over any stored value', () => {
    const saida = materializarFatosLi({ fotos: registro('mantida') }, [
      { campo: 'fotos', por: registro('enviando') },
    ]);
    expect(saida).toEqual({ fotos: registro('enviando') });
  });

  it('`reservarLi` refuses a compare-and-set that cannot land: `pausa`, nothing written', async () => {
    const db = montar({ fotos: registro('completa', AGORA_MS + 1) });
    const posse = await posseDe(db);
    const escritas = db.escritas.length;
    const err = await reservarLi(
      asDb(db),
      posse,
      [
        reserva('despacho-novo'),
        { campo: 'fotos', por: registro('enviando'), antes: registro('completa') },
      ],
      relogio,
    ).catch((e: unknown) => e);
    expect((err as LiReservaPerdidaError).veredito).toBe('pausa');
    expect(db.escritas.length).toBe(escritas);
    expect(posse.reservado).toEqual([]);
    expect(db.ler(CAMINHO)?.emEscrita).toBeUndefined();
  });

  it('NEAR-MISS: the record asked for is already the stored one ⇒ `reservarLi` lands, not a loss', async () => {
    const db = montar({ fotos: registro('enviando') });
    const posse = await posseDe(db);
    const fato: FatoAnuncioLi = {
      campo: 'fotos',
      por: registro('enviando'),
      antes: registro('completa'),
    };
    await reservarLi(asDb(db), posse, [fato], relogio);
    expect(db.ler(CAMINHO)?.fotos).toEqual(registro('enviando'));
  });

  it('NEAR-MISS: `reservarLi` with the expected record stored lands the record and records it', async () => {
    const db = montar({ fotos: registro('completa') });
    const posse = await posseDe(db);
    const fato: FatoAnuncioLi = {
      campo: 'fotos',
      por: registro('enviando'),
      antes: registro('completa'),
    };
    await reservarLi(asDb(db), posse, [fato], relogio);
    expect(db.ler(CAMINHO)?.fotos).toEqual(registro('enviando'));
    expect(posse.reservado).toEqual([fato]);
  });
});

describe('reservarLi, the reservation before a store write', () => {
  it('lands on the posse’s version; the posse moves to its writeTime and records the fact', async () => {
    const db = montar();
    const posse = await posseDe(db);
    await reservarLi(asDb(db), posse, [reserva('despacho-novo')], relogio);
    expect(db.ler(CAMINHO)?.emEscrita).toEqual({ [RAIZ]: entrada('despacho-novo') });
    expect(db.ler(CAMINHO)?.despacho).toBe('despacho-novo');
    expect(posse.versao).toEqual(db.carimboDe(CAMINHO));
    expect(posse.reservado).toEqual([reserva('despacho-novo')]);
  });

  it('a lost reply is our own landed write: resolves, nothing thrown', async () => {
    const db = montar();
    const posse = await posseDe(db);
    db.respostaPerdidaNaProximaEscrita(CAMINHO);
    await reservarLi(asDb(db), posse, [reserva('despacho-novo')], relogio);
    expect(posse.versao).toEqual(db.carimboDe(CAMINHO));
    expect(posse.reservado).toHaveLength(1);
  });

  it('beaten by a fact merge of the same run and step ⇒ `pausa`, posse on the fresh version', async () => {
    const db = montar();
    const posse = await posseDe(db);
    db.antesDaProximaEscrita(CAMINHO, () => {
      escreverPorFora(db, { ocultos: { [RAIZ]: 500 } });
    });
    const err = await reservarLi(asDb(db), posse, [reserva('despacho-novo')], relogio).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(LiReservaPerdidaError);
    expect((err as LiReservaPerdidaError).veredito).toBe('pausa');
    expect(posse.versao).toEqual(db.carimboDe(CAMINHO));
    expect(posse.reservado).toEqual([]);
    expect(db.ler(CAMINHO)?.emEscrita).toBeUndefined();
  });

  it.each([
    [
      'a takeover',
      (db: FakeDb) => {
        escreverPorFora(db, { execucao: 'exec-2', seq: 0 });
        return Promise.resolve();
      },
    ],
    [
      'a deleted document',
      async (db: FakeDb) => {
        await anuncioLojaIntegradaCollection.docRef(asDb(db), {}, `${CONTA}:${RAIZ}`).delete();
      },
    ],
  ])('beaten by %s ⇒ `parar`', async (_caso, fora) => {
    const db = montar();
    const posse = await posseDe(db);
    const versao = posse.versao;
    db.antesDaProximaEscrita(CAMINHO, async () => {
      await fora(db);
    });
    const err = await reservarLi(asDb(db), posse, [reserva('despacho-novo')], relogio).catch(
      (e: unknown) => e,
    );
    expect((err as LiReservaPerdidaError).veredito).toBe('parar');
    expect(posse.versao).toBe(versao);
  });
});

describe('checkpointLi, the step checkpoint', () => {
  const decisao = (fatos: readonly FatoAnuncioLi[] = []) => ({ fatos, montar: proximoPasso });

  it('lands: seq + 1, the next step, and the decision stamp; a fact patch carries none', async () => {
    const db = montar();
    const posse = await posseDe(db);
    expect(await checkpointLi(asDb(db), posse, decisao(), relogio)).toBe('gravado');
    expect(db.ler(CAMINHO)).toMatchObject({
      seq: 3,
      despacho: 'despacho-novo',
      atualizadoEm: AGORA_MS,
    });
    await mesclarFatosLi(asDb(db), CONTA, RAIZ, [{ mapa: 'ocultos', produtoId: RAIZ, por: 500 }]);
    const ultima = db.escritasEm(CAMINHO).at(-1)?.dados ?? {};
    expect(Object.keys(ultima)).toEqual(['ocultos']);
  });

  it('a lost reply ⇒ `gravado`', async () => {
    const db = montar();
    const posse = await posseDe(db);
    db.respostaPerdidaNaProximaEscrita(CAMINHO);
    expect(await checkpointLi(asDb(db), posse, decisao(), relogio)).toBe('gravado');
    expect(db.ler(CAMINHO)?.seq).toBe(3);
  });

  it('beaten by another dispatch’s checkpoint (seq + 1) ⇒ `sucessor-de-outro`, our facts merged', async () => {
    const db = montar();
    const posse = await posseDe(db);
    db.antesDaProximaEscrita(CAMINHO, () => {
      escreverPorFora(db, { seq: 3, despacho: 'despacho-outro' });
    });
    const r = await checkpointLi(
      asDb(db),
      posse,
      decisao([{ mapa: 'ocultos', produtoId: RAIZ, por: 500 }]),
      relogio,
    );
    expect(r).toBe('sucessor-de-outro');
    expect(db.ler(CAMINHO)).toMatchObject({
      seq: 3,
      despacho: 'despacho-outro',
      ocultos: { [RAIZ]: 500 },
    });
  });

  it('beaten by a fact merge ⇒ once more, re-derived from the FRESH document; the other fact kept', async () => {
    const db = montar();
    const posse = await posseDe(db);
    db.antesDaProximaEscrita(CAMINHO, () => {
      escreverPorFora(db, { ocultos: { 'prod-filho': 501 } });
    });
    const vistos: unknown[] = [];
    const r = await checkpointLi(
      asDb(db),
      posse,
      {
        fatos: [{ mapa: 'ocultos', produtoId: RAIZ, por: 500 }],
        montar: (b) => {
          vistos.push(b.ocultos);
          return proximoPasso(b);
        },
      },
      relogio,
    );
    expect(r).toBe('gravado');
    expect(vistos).toEqual([undefined, { 'prod-filho': 501 }]);
    expect(db.ler(CAMINHO)?.ocultos).toEqual({ 'prod-filho': 501, [RAIZ]: 500 });
  });

  it('beaten twice by fact merges ⇒ LiAnuncioConcorrenteError', async () => {
    const db = montar();
    const posse = await posseDe(db);
    db.antesDaProximaEscrita(CAMINHO, () => {
      escreverPorFora(db, { ocultos: { a: 1 } });
    });
    db.antesDaProximaEscrita(CAMINHO, () => {
      escreverPorFora(db, { ocultos: { a: 2 } });
    });
    await expect(checkpointLi(asDb(db), posse, decisao(), relogio)).rejects.toBeInstanceOf(
      LiAnuncioConcorrenteError,
    );
  });

  it('⚠️ NEAR-MISS: beaten at the same seq by another DECISION (the stamp moved) ⇒ no retry', async () => {
    const db = montar();
    const posse = await posseDe(db);
    db.antesDaProximaEscrita(CAMINHO, () => {
      escreverPorFora(db, { despacho: 'despacho-outro', atualizadoEm: AGORA_MS });
    });
    await expect(checkpointLi(asDb(db), posse, decisao(), relogio)).rejects.toBeInstanceOf(
      LiAnuncioConcorrenteError,
    );
    expect(db.ler(CAMINHO)?.seq).toBe(2);
  });

  it('beaten by a takeover ⇒ `parado`: facts merged, no decision field moved', async () => {
    const db = montar();
    const posse = await posseDe(db);
    db.antesDaProximaEscrita(CAMINHO, () => {
      escreverPorFora(db, { execucao: 'exec-2', seq: 0, despacho: 'despacho-novo-run' });
    });
    const antes = { execucao: 'exec-2', seq: 0, despacho: 'despacho-novo-run' };
    const r = await checkpointLi(
      asDb(db),
      posse,
      decisao([{ mapa: 'ocultos', produtoId: RAIZ, por: 500 }]),
      relogio,
    );
    expect(r).toBe('parado');
    expect(db.ler(CAMINHO)).toMatchObject({ ...antes, ocultos: { [RAIZ]: 500 } });
    expect(db.ler(CAMINHO)?.passo).toEqual(docAnuncio().passo);
  });
});

describe('decisaoSemFatosLi, what tells one decision write from another', () => {
  it('drops the five fact keys and keeps every decision key', () => {
    const decisao = {
      seq: 3,
      passo: null,
      membros: [],
      gate: null,
      avisos: [],
      despacho: 'despacho-novo',
      atualizadoEm: AGORA_MS,
    };
    const fatos = {
      emEscrita: {},
      ocultos: {},
      intencao: null,
      descricaoNaLoja: null,
      fotos: null,
    };
    expect(decisaoSemFatosLi({ ...fatos, ...decisao })).toEqual(decisao);
  });
});

describe('mesclarFatosLi, the fact merge', () => {
  it('nothing to change ⇒ no write', async () => {
    const db = montar({ ocultos: { [RAIZ]: 500 } });
    const antes = db.escritas.length;
    await mesclarFatosLi(asDb(db), CONTA, RAIZ, [{ mapa: 'ocultos', produtoId: RAIZ, por: 500 }]);
    await mesclarFatosLi(asDb(db), CONTA, RAIZ, []);
    expect(db.escritas.length).toBe(antes);
  });

  it('three losses ⇒ throws', async () => {
    const db = montar();
    for (let i = 0; i < 3; i++) {
      db.antesDaProximaEscrita(CAMINHO, () => {
        escreverPorFora(db, { pausas: i + 1 });
      });
    }
    await expect(
      mesclarFatosLi(asDb(db), CONTA, RAIZ, [{ mapa: 'ocultos', produtoId: RAIZ, por: 500 }]),
    ).rejects.toBeInstanceOf(LiAnuncioConcorrenteError);
  });

  it('⚠️ NEAR-MISS: two losses, then it lands', async () => {
    const db = montar();
    for (let i = 0; i < 2; i++) {
      db.antesDaProximaEscrita(CAMINHO, () => {
        escreverPorFora(db, { pausas: i + 1 });
      });
    }
    await mesclarFatosLi(asDb(db), CONTA, RAIZ, [{ mapa: 'ocultos', produtoId: RAIZ, por: 500 }]);
    expect(db.ler(CAMINHO)?.ocultos).toEqual({ [RAIZ]: 500 });
  });
});

describe('the end stamp and what the card keeps', () => {
  const erroStatus: FimAnuncioLi = {
    estado: ESTADO_ANUNCIO_LI.erro,
    codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
    params: { acao: ACAO_ANUNCIO_LI.pausar },
    problemas: [],
    fatos: [],
    notas: [],
  };
  const erroEnviar = {
    codigo: 'sku-ja-existe',
    codigoDe: 'enviar',
    mensagem: 'frase do envio',
    problemas: [{ produtoId: RAIZ, codigo: 'sku-ja-existe', mensagem: 'frase' }],
  };

  it('a status error over an open Enviar error keeps the card and adds ONE note with `caso`', () => {
    const p = decisoesDoFimLi(erroEnviar, ACAO_ANUNCIO_LI.pausar, erroStatus);
    expect(p).not.toHaveProperty('codigo');
    expect(p).not.toHaveProperty('codigoDe');
    expect(p).not.toHaveProperty('mensagem');
    expect(p).not.toHaveProperty('problemas');
    expect(p.avisos).toEqual([
      expect.objectContaining({ codigo: 'loja-nao-respondeu', caso: 'pausar', itens: [] }),
    ]);
    const segunda = decisoesDoFimLi(
      { ...erroEnviar, avisos: p.avisos },
      ACAO_ANUNCIO_LI.pausar,
      erroStatus,
    );
    expect(segunda.avisos).toHaveLength(1);
  });

  it('⚠️ NEAR-MISS: over an Enviar with no open code, the status error is written', () => {
    const p = decisoesDoFimLi({ ...erroEnviar, codigo: null }, ACAO_ANUNCIO_LI.pausar, erroStatus);
    expect(p).toMatchObject({ codigo: 'loja-nao-respondeu', codigoDe: 'pausar', problemas: [] });
    expect(p).not.toHaveProperty('avisos');
  });

  it('an Enviar error over an open Enviar error replaces it; a `concluido` clears the card', () => {
    const fim: FimAnuncioLi = { ...erroStatus, params: { acao: ACAO_ANUNCIO_LI.enviar } };
    expect(decisoesDoFimLi(erroEnviar, ACAO_ANUNCIO_LI.enviar, fim)).toMatchObject({
      codigo: 'loja-nao-respondeu',
      codigoDe: 'enviar',
    });
    const ok: FimAnuncioLi = { estado: ESTADO_ANUNCIO_LI.concluido, fatos: [], notas: [] };
    expect(decisoesDoFimLi({}, ACAO_ANUNCIO_LI.reativar, ok)).toEqual({
      estado: 'concluido',
      progresso: null,
      codigo: null,
      codigoDe: null,
      mensagem: null,
      problemas: [],
    });
    expect(decisoesDoFimLi({}, ACAO_ANUNCIO_LI.pausar, { ...ok, pausado: true }).pausado).toBe(
      true,
    );
  });

  it('a Pausar that ended well over an open Enviar error keeps the card’s error and still says paused', () => {
    const ok = {
      estado: ESTADO_ANUNCIO_LI.concluido,
      fatos: [],
      notas: [],
      pausado: true,
    } as const;
    expect(decisoesDoFimLi(erroEnviar, ACAO_ANUNCIO_LI.pausar, ok)).toEqual({
      estado: 'concluido',
      progresso: null,
      pausado: true,
    });
  });

  it.each([
    ['concluido', { estado: ESTADO_ANUNCIO_LI.concluido, fatos: [], notas: [] }],
    ['simulado', { estado: ESTADO_ANUNCIO_LI.simulado, fatos: [], notas: [] }],
    ['erro', erroStatus],
  ] satisfies [string, FimAnuncioLi][])(
    'an end `%s` that says whether the product is paused writes it; NEAR-MISS: one that does not leaves it out',
    (_estado, fim) => {
      const de = (f: FimAnuncioLi) => decisoesDoFimLi({}, ACAO_ANUNCIO_LI.enviar, f);
      expect(de({ ...fim, pausado: false })).toEqual({ ...de(fim), pausado: false });
      expect(de(fim)).not.toHaveProperty('pausado');
    },
  );

  describe('the problems an error end writes', () => {
    const A = { produtoId: 'prod-filho-1', codigo: 'sku-diferente', mensagem: 'frase A' };
    const B = { produtoId: 'prod-filho-2', codigo: 'sku-diferente', mensagem: 'frase B' };
    const C = { produtoId: 'prod-filho-1', codigo: 'produto-removido', mensagem: 'frase C' };
    const fimDe = (acao: AcaoAnuncioLi, problemas: ProblemaAnuncioLi[]): FimAnuncioLi => ({
      ...erroStatus,
      params: { acao },
      problemas,
    });

    it('an Enviar’s keeps those its run recorded, each member and code once, and adds its own', () => {
      const p = decisoesDoFimLi(
        { problemas: [A] },
        ACAO_ANUNCIO_LI.enviar,
        fimDe(ACAO_ANUNCIO_LI.enviar, [A, B, C]),
      );
      expect(p.problemas).toEqual([A, B, C]);
    });

    it('⚠️ NEAR-MISS: an Enviar’s over a stored list that does not read ⇒ only its own', () => {
      const p = decisoesDoFimLi(
        { problemas: 'x' },
        ACAO_ANUNCIO_LI.enviar,
        fimDe(ACAO_ANUNCIO_LI.enviar, [B]),
      );
      expect(p.problemas).toEqual([B]);
    });

    it('⚠️ NEAR-MISS: a status job’s replaces the stored list with its own', () => {
      const fim = fimDe(ACAO_ANUNCIO_LI.reativar, [B]);
      const p = decisoesDoFimLi({ problemas: [A] }, ACAO_ANUNCIO_LI.reativar, fim);
      expect(p.problemas).toEqual([B]);
    });
  });

  it('the end never bumps `seq`', async () => {
    const db = montar();
    const posse = await posseDe(db);
    const r = await encerrarLi(
      asDb(db),
      posse,
      { fatos: [], montar: (b) => decisoesDoFimLi(b, ACAO_ANUNCIO_LI.pausar, erroStatus) },
      relogio,
    );
    expect(r).toBe('gravado');
    expect(db.ler(CAMINHO)).toMatchObject({ seq: 2, estado: 'erro', despacho: 'despacho-novo' });
  });

  it('a stamp on a read’s version: lost to another writer ⇒ `parado`, never re-applied', async () => {
    const db = montar();
    const posse = await posseDe(db);
    escreverPorFora(db, { pausas: 1 });
    const r = await carimbarLi(asDb(db), posse, { estado: 'erro', codigo: 'fila' });
    expect(r).toBe('parado');
    expect(db.ler(CAMINHO)?.estado).toBe('executando');
  });
});

describe('mesclarNotasLi', () => {
  const nota = (caso: string | null, mensagem: string, itens: string[]) => ({
    codigo: 'sem-fotos',
    caso,
    mensagem,
    itens,
  });

  it('EQUAL: one (codigo, caso) ⇒ one note, the newer sentence, the items of both once', () => {
    expect(
      mesclarNotasLi([nota('a', 'velha', ['x', 'y'])], [nota('a', 'nova', ['y', 'z'])]),
    ).toEqual([nota('a', 'nova', ['x', 'y', 'z'])]);
  });

  it('⚠️ NEAR-MISS: another `caso` is another note; past the cap, the oldest go', () => {
    expect(mesclarNotasLi([nota('a', 'm', [])], [nota('b', 'm', [])])).toHaveLength(2);
    const muitas = Array.from({ length: MAX_NOTAS_ANUNCIO_LI }, (_, i) =>
      nota(`c${String(i)}`, 'm', []),
    );
    const saida = mesclarNotasLi(muitas, [nota('nova', 'm', [])]);
    expect(saida).toHaveLength(MAX_NOTAS_ANUNCIO_LI);
    expect(saida[0]?.caso).toBe('c1');
    expect(saida.at(-1)?.caso).toBe('nova');
  });
});

describe('emAndamentoAnuncioLi, a job that still runs', () => {
  const executando = { estado: ESTADO_ANUNCIO_LI.executando };
  it('EQUAL: running, stamped 1 ms inside the window, or never stamped ⇒ still runs', () => {
    const quase = AGORA_MS - PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS + 1;
    expect(emAndamentoAnuncioLi({ ...executando, atualizadoEm: quase }, AGORA_MS)).toBe(true);
    expect(emAndamentoAnuncioLi({ ...executando, atualizadoEm: null }, AGORA_MS)).toBe(true);
  });

  it('⚠️ NEAR-MISS: stamped exactly 30 minutes ago, or ended with a fresh stamp ⇒ not running', () => {
    const limite = AGORA_MS - PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS;
    expect(PRAZO_SEM_PROGRESSO_ANUNCIO_LI_MS).toBe(1_800_000);
    expect(emAndamentoAnuncioLi({ ...executando, atualizadoEm: limite }, AGORA_MS)).toBe(false);
    const fim = { estado: ESTADO_ANUNCIO_LI.concluido, atualizadoEm: AGORA_MS };
    expect(emAndamentoAnuncioLi(fim, AGORA_MS)).toBe(false);
  });
});

describe('gravarInicioAnuncioLi, the start of a Pausar or a Reativar', () => {
  const ALVO = { contaId: CONTA, produtoId: RAIZ };
  const INICIO = { acao: ACAO_ANUNCIO_LI.pausar, execucao: 'exec-2', agoraMs: AGORA_MS };
  const DECISOES = {
    acao: 'pausar',
    estado: 'executando',
    execucao: 'exec-2',
    seq: 0,
    pausas: 0,
    passo: null,
    despacho: null,
    membros: [],
    gate: null,
    orfaos: null,
    cadastro: null,
    ausenciaConfirmada: null,
    progresso: null,
    iniciadoEm: AGORA_MS,
    atualizadoEm: AGORA_MS,
  };
  const FATOS = {
    ocultos: { 'prod-filho-1': 501 },
    emEscrita: { [RAIZ]: entrada('despacho-anterior') },
    intencao: {
      produtoId: RAIZ,
      sku: 'SKU-A',
      execucao: 'exec-1',
      despacho: 'despacho-anterior',
      em: AGORA_MS - 5_000,
    },
  };
  const ler = (db: FakeDb) => lerAnuncioLi(asDb(db), CONTA, RAIZ);
  const iniciar = async (db: FakeDb, inicio = INICIO) =>
    gravarInicioAnuncioLi(asDb(db), ALVO, await ler(db), inicio);

  it('absent ⇒ ONE create of the whole parsed document, on its writeTime', async () => {
    const db = new FakeDb();
    const r = await iniciar(db);
    expect(db.escritas.map((e) => e.verbo)).toEqual(['create']);
    expect(r.kind).toBe('gravado');
    if (r.kind === 'gravado') expect(r.versao).toEqual(db.carimboDe(CAMINHO));
    const lido = await ler(db);
    expect(lido.kind).toBe('lido');
    expect(db.ler(CAMINHO)).toMatchObject({
      ...DECISOES,
      contaId: CONTA,
      produtoId: RAIZ,
      codigo: null,
      avisos: [],
      pausado: false,
    });
    expect(db.ler(CAMINHO)?.ocultos).toEqual({});
    expect(db.ler(CAMINHO)?.emEscrita).toEqual({});
  });

  it('a lost create reply: the document holds our start ⇒ `gravado` on the read’s version', async () => {
    const db = new FakeDb();
    const nossa = new FakeDb();
    await gravarInicioAnuncioLi(asDb(nossa), ALVO, { kind: 'ausente' }, INICIO);
    db.antesDaProximaEscrita(CAMINHO, () => {
      db.seed(CAMINHO, nossa.ler(CAMINHO) ?? {});
    });
    const r = await iniciar(db);
    expect(r.kind).toBe('gravado');
    if (r.kind === 'gravado') expect(r.versao).toEqual(db.carimboDe(CAMINHO));
    expect(db.escritas).toEqual([]);
  });

  it('⚠️ NEAR-MISS: the create met ANOTHER start ⇒ `perdido`, with that read', async () => {
    const db = new FakeDb();
    db.antesDaProximaEscrita(CAMINHO, () => {
      db.seed(CAMINHO, docAnuncio({ execucao: 'exec-9', seq: 0, passo: null }));
    });
    const r = await iniciar(db);
    expect(r.kind).toBe('perdido');
    if (r.kind === 'perdido' && r.leitura.kind === 'lido') {
      expect(r.leitura.doc.execucao).toBe('exec-9');
    } else {
      throw new TypeError('esperava uma leitura do outro início');
    }
  });

  it('stored ⇒ ONE guarded update: decisions reset, facts and the card’s own fields as stored', async () => {
    const ficha = { categorias: [1], marca: null, destaque: null, usado: null, descricao: null };
    const db = montar({
      ...FATOS,
      acao: 'reativar',
      seq: 4,
      pausas: 3,
      despacho: 'despacho-anterior',
      membros: [{ produtoId: RAIZ, idLi: 500, feito: false, pular: [] }],
      gate: { ids: [501], aConferir: [], voltas: 1 },
      opcoes: { mostrar: true, baixarPreco: false },
      pausado: true,
      url: 'https://loja.invalid/produto-500',
      ficha,
    });
    const antes = db.ler(CAMINHO) ?? {};
    const versao = db.carimboDe(CAMINHO);
    expect((await ler(db)).kind).toBe('lido');
    const r = await iniciar(db);
    expect(r.kind).toBe('gravado');
    const [escrita] = db.escritas;
    expect(db.escritas).toHaveLength(1);
    expect(escrita?.verbo).toBe('update');
    expect(escrita?.dados).not.toHaveProperty('ocultos');
    expect(escrita?.dados).not.toHaveProperty('emEscrita');
    expect(escrita?.dados).not.toHaveProperty('intencao');
    const depois = db.ler(CAMINHO) ?? {};
    expect(depois).toMatchObject(DECISOES);
    for (const chave of ['ocultos', 'emEscrita', 'intencao', 'opcoes', 'pausado', 'url', 'ficha']) {
      expect(depois[chave]).toEqual(antes[chave]);
    }
    if (r.kind === 'gravado') {
      expect(r.versao).toEqual(db.carimboDe(CAMINHO));
      expect(r.versao).not.toEqual(versao);
      expect(r.bruto).toEqual(depois);
    }
  });

  it('an unreadable document with a header ⇒ ONE guarded update; it reads after, facts kept', async () => {
    const db = montar({ ...FATOS, passo: { produtoId: RAIZ, etapa: 'etapa-futura', pausas: 0 } });
    const leitura = await ler(db);
    expect(leitura.kind).toBe('ilegivel');
    const r = await gravarInicioAnuncioLi(asDb(db), ALVO, leitura, INICIO);
    expect(r.kind).toBe('gravado');
    expect(db.escritas.map((e) => e.verbo)).toEqual(['update']);
    const depois = await ler(db);
    expect(depois.kind).toBe('lido');
    expect(db.ler(CAMINHO)).toMatchObject({ ...DECISOES, ...FATOS });
  });

  it('a lost update reply ⇒ `gravado`; a fact merge landing before the re-read changes nothing', async () => {
    for (const comFato of [false, true]) {
      const db = montar(FATOS);
      db.respostaPerdidaNaProximaEscrita(CAMINHO);
      if (comFato) {
        db.antesDaProximaLeitura(CAMINHO, () => {});
        db.antesDaProximaLeitura(CAMINHO, () => {
          escreverPorFora(db, { ocultos: { 'prod-filho-1': 501, 'prod-filho-2': 502 } });
        });
      }
      const r = await iniciar(db);
      expect(r.kind).toBe('gravado');
      if (r.kind === 'gravado') expect(r.versao).toEqual(db.carimboDe(CAMINHO));
      expect(db.ler(CAMINHO)).toMatchObject(DECISOES);
    }
  });

  it('⚠️ NEAR-MISS: another start’s DECISION landed first ⇒ `perdido` with the fresh read', async () => {
    const db = montar(FATOS);
    db.antesDaProximaEscrita(CAMINHO, () => {
      escreverPorFora(db, { execucao: 'exec-9', seq: 0, passo: null, atualizadoEm: AGORA_MS });
    });
    const r = await iniciar(db);
    expect(r.kind).toBe('perdido');
    if (r.kind === 'perdido' && r.leitura.kind === 'lido') {
      expect(r.leitura.doc.execucao).toBe('exec-9');
    } else {
      throw new TypeError('esperava a leitura fresca');
    }
    expect(db.ler(CAMINHO)?.execucao).toBe('exec-9');
  });

  it('the document deleted before our update ⇒ `perdido`, absent', async () => {
    const db = montar(FATOS);
    db.antesDaProximaEscrita(CAMINHO, async () => {
      await anuncioLojaIntegradaCollection.docRef(asDb(db), {}, `${CONTA}:${RAIZ}`).delete();
    });
    expect(await iniciar(db)).toEqual({ kind: 'perdido', leitura: { kind: 'ausente' } });
  });

  describe('the card', () => {
    const notaEnviar = { codigo: 'fluxo-nao-enviado', caso: 'preco', mensagem: 'nota', itens: [] };
    const notaPausar = { codigo: 'ja-fora-da-loja', caso: 'pausar', mensagem: 'nota', itens: [] };
    const notaReativar = { codigo: 'simulacao', caso: 'reativar', mensagem: 'nota', itens: [] };
    const erroEnviar = {
      codigo: 'sku-ja-existe',
      codigoDe: 'enviar',
      mensagem: 'frase do envio',
      problemas: [{ produtoId: RAIZ, codigo: 'sku-ja-existe', mensagem: 'frase' }],
    };

    it('over an open Enviar error: the error kept, the status notes dropped, the Enviar’s kept', async () => {
      const db = montar({ ...erroEnviar, avisos: [notaEnviar, notaPausar, notaReativar] });
      await iniciar(db);
      expect(db.ler(CAMINHO)).toMatchObject({ ...erroEnviar, avisos: [notaEnviar] });
    });

    it('⚠️ NEAR-MISS: over an Enviar that ended well, the card is cleared, notes too', async () => {
      const db = montar({ ...erroEnviar, codigo: null, avisos: [notaEnviar, notaPausar] });
      await iniciar(db);
      expect(db.ler(CAMINHO)).toMatchObject({
        codigo: null,
        codigoDe: null,
        mensagem: null,
        problemas: [],
        avisos: [],
      });
    });

    it('stored notes that do not read, under an open Enviar error, are left as stored', async () => {
      const db = montar({ ...erroEnviar, avisos: 'quebrado' });
      const r = await gravarInicioAnuncioLi(asDb(db), ALVO, await ler(db), INICIO);
      expect(r.kind).toBe('gravado');
      expect(db.escritas[0]?.dados).not.toHaveProperty('avisos');
      expect(db.ler(CAMINHO)?.avisos).toBe('quebrado');
    });
  });
});

describe('gravarInicioAnuncioLi, the start of an Enviar', () => {
  const ALVO = { contaId: CONTA, produtoId: RAIZ };
  const FICHA = { categorias: [1], marca: 1, destaque: false, usado: false, descricao: null };
  const ENVIAR = {
    acao: ACAO_ANUNCIO_LI.enviar,
    execucao: 'exec-2',
    agoraMs: AGORA_MS,
    ficha: FICHA,
    fichaEm: AGORA_MS - 60_000,
    opcoes: { mostrar: false, baixarPreco: false },
    ausenciaConfirmada: null,
  };
  const FATOS = {
    ocultos: { 'prod-filho-1': 501 },
    emEscrita: { [RAIZ]: entrada('despacho-anterior') },
  };
  const ler = (db: FakeDb) => lerAnuncioLi(asDb(db), CONTA, RAIZ);

  it('absent ⇒ ONE create carrying the card, the two choices as clicked and no confirmed absence', async () => {
    const db = new FakeDb();
    const r = await gravarInicioAnuncioLi(asDb(db), ALVO, await ler(db), ENVIAR);
    expect(r.kind).toBe('gravado');
    expect(db.escritas.map((e) => e.verbo)).toEqual(['create']);
    expect(db.ler(CAMINHO)).toMatchObject({
      acao: 'enviar',
      estado: 'executando',
      execucao: 'exec-2',
      seq: 0,
      passo: null,
      membros: [],
      cadastro: null,
      ficha: FICHA,
      fichaEm: AGORA_MS - 60_000,
      fichaEnviadaEm: AGORA_MS - 60_000,
      opcoes: { mostrar: false, baixarPreco: false },
      ausenciaConfirmada: null,
      codigo: null,
      problemas: [],
      avisos: [],
    });
  });

  it('over an open Enviar error: the card is cleared, the facts stay, both choices are written as clicked', async () => {
    const db = montar({
      ...FATOS,
      acao: 'enviar',
      estado: 'erro',
      codigo: 'sku-ja-existe',
      codigoDe: 'enviar',
      mensagem: 'frase do envio',
      problemas: [{ produtoId: RAIZ, codigo: 'sku-ja-existe', mensagem: 'frase' }],
      avisos: [{ codigo: 'fluxo-nao-enviado', caso: 'preco', mensagem: 'nota', itens: [] }],
      cadastro: { categorias: [{ id: 1, nome: 'Categoria' }], marcas: null },
      opcoes: { mostrar: false, baixarPreco: false },
      ausenciaConfirmada: 'SKU-A',
    });
    const inicio = { ...ENVIAR, opcoes: { mostrar: true, baixarPreco: true } };
    const r = await gravarInicioAnuncioLi(asDb(db), ALVO, await ler(db), inicio);
    expect(r.kind).toBe('gravado');
    expect(db.escritas.map((e) => e.verbo)).toEqual(['update']);
    expect(db.ler(CAMINHO)).toMatchObject({
      ...FATOS,
      acao: 'enviar',
      codigo: null,
      codigoDe: null,
      mensagem: null,
      problemas: [],
      avisos: [],
      cadastro: null,
      opcoes: { mostrar: true, baixarPreco: true },
    });
  });

  it('⚠️ NEAR-MISS: a stored confirmed absence is never kept by a start that confirms none', async () => {
    const db = montar({ ausenciaConfirmada: 'SKU-A' });
    await gravarInicioAnuncioLi(asDb(db), ALVO, await ler(db), ENVIAR);
    expect(db.ler(CAMINHO)?.ausenciaConfirmada).toBeNull();
    const confirmada = montar();
    await gravarInicioAnuncioLi(asDb(confirmada), ALVO, await ler(confirmada), {
      ...ENVIAR,
      ausenciaConfirmada: 'SKU-A',
    });
    expect(confirmada.ler(CAMINHO)?.ausenciaConfirmada).toBe('SKU-A');
  });
});

describe('gravarFichaLi, saving the card alone', () => {
  const ALVO = { contaId: CONTA, produtoId: RAIZ };
  const VELHA = { categorias: [1], marca: 1, destaque: false, usado: false, descricao: null };
  const CARTAO = {
    ficha: { categorias: [2, 3], marca: null, destaque: true, usado: false, descricao: 'Texto' },
    fichaEm: AGORA_MS,
  };
  /** An Enviar that ended with an error, its card and facts stored. */
  const TERMINADO = {
    acao: 'enviar',
    estado: 'erro',
    codigo: 'sku-ja-existe',
    codigoDe: 'enviar',
    mensagem: 'frase do envio',
    problemas: [{ produtoId: RAIZ, codigo: 'sku-ja-existe', mensagem: 'frase' }],
    opcoes: { mostrar: true, baixarPreco: true },
    ausenciaConfirmada: 'SKU-A',
    ocultos: { 'prod-filho-1': 501 },
    emEscrita: { [RAIZ]: entrada('despacho-anterior') },
    ficha: VELHA,
    fichaEm: AGORA_MS - 60_000,
  };
  const ler = (db: FakeDb) => lerAnuncioLi(asDb(db), CONTA, RAIZ);
  const salvar = async (db: FakeDb) => gravarFichaLi(asDb(db), ALVO, await ler(db), CARTAO);

  it('absent ⇒ ONE create of a document that never ran, holding the card and its stamp', async () => {
    const db = new FakeDb();
    const r = await salvar(db);
    expect(db.escritas.map((e) => e.verbo)).toEqual(['create']);
    expect(r).toEqual({
      kind: 'gravado',
      versao: db.carimboDe(CAMINHO),
      bruto: db.ler(CAMINHO),
    });
    // Whole: every other field is the schema's own default, so no job field says a run began.
    const doc = anuncioLojaIntegradaSchema.parse({
      ...ALVO,
      ...CARTAO,
      acao: ACAO_ANUNCIO_LI.enviar,
      estado: ESTADO_ANUNCIO_LI.rascunho,
    });
    expect(db.ler(CAMINHO)).toEqual(doc);
    expect([doc.execucao, doc.iniciadoEm, doc.atualizadoEm]).toEqual([null, null, null]);
    expect(emAndamentoAnuncioLi(doc, AGORA_MS)).toBe(false);
  });

  it('stored ⇒ ONE update of the two fields; every other one, the decision stamp included, as stored', async () => {
    const db = montar(TERMINADO);
    const antes = db.ler(CAMINHO);
    const r = await salvar(db);
    expect(db.escritas).toMatchObject([{ verbo: 'update' }]);
    expect(db.escritas[0]?.dados).toEqual(CARTAO);
    expect(db.ler(CAMINHO)).toEqual({ ...antes, ...CARTAO });
    expect(r).toEqual({
      kind: 'gravado',
      versao: db.carimboDe(CAMINHO),
      bruto: { ...antes, ...CARTAO },
    });
  });

  it('a card with no stamp ⇒ stored with `null`, over a document and over none, its reply lost or not', async () => {
    const semCarimbo = { ...CARTAO, fichaEm: null };
    for (const db of [new FakeDb(), montar(TERMINADO)]) {
      const r = await gravarFichaLi(asDb(db), ALVO, await ler(db), semCarimbo);
      expect(r.kind).toBe('gravado');
      expect(db.ler(CAMINHO)).toMatchObject(semCarimbo);
    }
    const db = montar(TERMINADO);
    db.respostaPerdidaNaProximaEscrita(CAMINHO, grpc(14, 'UNAVAILABLE'));
    expect((await gravarFichaLi(asDb(db), ALVO, await ler(db), semCarimbo)).kind).toBe('gravado');
  });

  it('a stored field that does not read ⇒ the card lands, that field as stored', async () => {
    const db = montar({ ...TERMINADO, pausas: 'nao-e-um-numero' });
    const antes = db.ler(CAMINHO);
    expect((await salvar(db)).kind).toBe('gravado');
    expect(db.ler(CAMINHO)).toEqual({ ...antes, ...CARTAO });
  });

  it.each([
    ['a fact merge', { ocultos: {} }],
    ['another click’s card', { ficha: null, fichaEm: AGORA_MS - 1 }],
    ['another click’s card of the same millisecond', { fichaEm: AGORA_MS }],
    ['the same card saved at another time', { ...CARTAO, fichaEm: AGORA_MS - 1 }],
  ])('%s landing after the read ⇒ `perdido` with it, nothing of ours written', async (_c, over) => {
    const db = montar(TERMINADO);
    db.antesDaProximaEscrita(CAMINHO, () => {
      escreverPorFora(db, over);
    });
    const r = await salvar(db);
    expect(r).toEqual({ kind: 'perdido', leitura: await ler(db) });
    expect(db.escritas).toEqual([]);
    expect(db.ler(CAMINHO)).toMatchObject(over);
  });

  it('a create that meets a document ⇒ `perdido` with it, that document untouched', async () => {
    const db = new FakeDb();
    db.antesDaProximaEscrita(CAMINHO, () => {
      db.seed(CAMINHO, docAnuncio());
    });
    const r = await salvar(db);
    expect(r).toEqual({ kind: 'perdido', leitura: await ler(db) });
    expect(db.ler(CAMINHO)).toEqual(docAnuncio());
  });

  it('a lost reply of the create, and of the update ⇒ `gravado` on the read’s version', async () => {
    const nossa = new FakeDb();
    await gravarFichaLi(asDb(nossa), ALVO, { kind: 'ausente' }, CARTAO);
    const criado = new FakeDb();
    criado.antesDaProximaEscrita(CAMINHO, () => {
      criado.seed(CAMINHO, nossa.ler(CAMINHO) ?? {});
    });
    const guardado = montar(TERMINADO);
    guardado.respostaPerdidaNaProximaEscrita(CAMINHO, grpc(14, 'UNAVAILABLE'));
    for (const db of [criado, guardado]) {
      expect(await salvar(db)).toEqual({
        kind: 'gravado',
        versao: db.carimboDe(CAMINHO),
        bruto: db.ler(CAMINHO),
      });
      expect(db.ler(CAMINHO)).toMatchObject(CARTAO);
    }
  });

  it.each([
    ['a transient failure that wrote nothing', grpc(14, 'UNAVAILABLE')],
    ['a write this service may not make', grpc(7, 'PERMISSION_DENIED')],
  ])('⚠️ NEAR-MISS: %s ⇒ rethrown, over a document and over none', async (_c, falha) => {
    for (const db of [new FakeDb(), montar(TERMINADO)]) {
      const antes = db.ler(CAMINHO);
      db.falharEscrita(CAMINHO, falha);
      await expect(salvar(db)).rejects.toBe(falha);
      expect(db.ler(CAMINHO)).toEqual(antes);
    }
  });
});
