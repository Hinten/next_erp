/**
 * `candidatosPrecoReconcile.ts` (master plan step 13, PR 13-f2): what the nightly by-id price read
 * DECIDES, pure — the batch over the buckets, the classification of an answered call through the
 * shared price rules, the byte-capped lists, the anomaly bound and the halving transitions. Every
 * id and price is invented (`testing/precoLi.ts` conventions); answers are classified by the
 * package's own pure classifier over invented rows.
 */
import {
  type LeituraSetPrecoLi,
  type PrecoProdutoLinhaLi,
  classificarSetPrecoLi,
} from '@delfrance/integrations-loja-integrada';
import {
  type AlvoSnapshotPrecoLi,
  type CandidatoPrecoLi,
  type EntradaSnapshotPrecoLi,
  type EnviadoPrecoLi,
  FLAG_ENTRADA_PRECO_LI,
  FORMA_PROMO_LIMPA_LI,
  type FormaPromoLimpaLi,
  type ReconcileContaPrecoLi,
  assinaturaEnvioPrecoLi,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { RUN_A, RUN_B } from '../../testing/reconcileEstoqueLi';
import { type LinhaPrecoInventadaLi, linhaPrecoLi } from '../../testing/precoLi';
import { bytesArmazenadosLi, bytesDoCampoLi } from './bytesFirestoreLi';
import {
  CONTADOR_LEITURA_PRECO_LI,
  FOLGA_BYTES_RAIZ_PRECO_LI,
  JANELA_BALDES_LEITURA_PRECO_LI,
  LIMITE_BYTES_LISTAS_PRECO_LI,
  LOTE_MAXIMO_PRECO_LI,
  ListaCandidatosPrecoLi,
  type PerguntaPrecoLi,
  classificarLotePrecoLi,
  cursorAposRespostaLi,
  cursorDoRunPrecoLi,
  decidirFalhaDeLotePrecoLi,
  leituraTerminadaPrecoLi,
  limiteLeituraSuspeitaPrecoLi,
  ordemCandidatoPrecoLi,
  proximoLotePrecoLi,
} from './candidatosPrecoReconcile';
import {
  type BaldeLeituraPrecoLi,
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
} from './estadoPrecoReconcile';
import { IDS_BALDES_SNAPSHOT_LI } from './snapshotReconcile';

/* -------------------------------------------------------------------------- */
/*                                   Helpers                                  */
/* -------------------------------------------------------------------------- */

const C = CONTADOR_LEITURA_PRECO_LI;

const valida = (
  p: string,
  a: AlvoSnapshotPrecoLi | null,
  extra: Partial<EntradaSnapshotPrecoLi> = {},
): EntradaSnapshotPrecoLi => ({
  p,
  f: FLAG_ENTRADA_PRECO_LI.valido,
  ...(a === null ? {} : { a }),
  ...extra,
});

/** All 32 buckets of THIS run, `entradas` placed by the store-id partition. */
function baldesDe(
  entradas: Readonly<Record<string, EntradaSnapshotPrecoLi>>,
  outros: readonly string[] = [],
): Map<string, BaldeLeituraPrecoLi> {
  const mapa = new Map<string, BaldeLeituraPrecoLi>();
  for (const id of IDS_BALDES_SNAPSHOT_LI) {
    const e = new Map<string, EntradaSnapshotPrecoLi>();
    if (!outros.includes(id)) {
      for (const [idLi, entrada] of Object.entries(entradas)) {
        if (baldeSnapshotEstoqueLi(idLi) === id) e.set(idLi, entrada);
      }
    }
    mapa.set(id, { id, desteRun: !outros.includes(id), e });
  }
  return mapa;
}

const cursor = (over: Partial<ReconcileContaPrecoLi> = {}): ReconcileContaPrecoLi => ({
  execucaoId: RUN_A,
  balde: 0,
  apos: null,
  lote: LOTE_MAXIMO_PRECO_LI,
  iniciadoEmMs: 1_000,
  ...over,
});

function lote(mapa: ReadonlyMap<string, BaldeLeituraPrecoLi>, c: ReconcileContaPrecoLi) {
  const r = proximoLotePrecoLi((id) => mapa.get(id), c);
  if (r.tipo !== 'lote') throw new Error(`esperado um lote, veio ${r.tipo}`);
  return r;
}

const ids = (perguntas: readonly PerguntaPrecoLi[]) => perguntas.map((p) => p.idLi);

const pergunta = (
  idLi: string,
  c: number,
  q: number | null,
  anterior: AlvoSnapshotPrecoLi | null = null,
): PerguntaPrecoLi => ({ idLi, produtoId: `prod-${idLi}`, alvo: { c, q }, anterior });

/** The package's own classification of an invented answer to `pedidos`. */
function resposta(
  pedidos: readonly string[],
  objects: readonly unknown[],
  notFound: readonly unknown[] = [],
): LeituraSetPrecoLi {
  return classificarSetPrecoLi(pedidos, { objects, not_found: notFound });
}

/** One asked id answered by one row with these leaves. */
function umaLinha(
  idLi: string,
  cheio: string | number | null,
  promocional: string | number | null,
): LeituraSetPrecoLi {
  return resposta(
    [idLi],
    [linhaPrecoLi(Number(idLi), { cheio, promocional } as Partial<LinhaPrecoInventadaLi>)],
  );
}

function classificar(
  perguntas: readonly PerguntaPrecoLi[],
  r: LeituraSetPrecoLi,
  o: {
    readonly forma?: FormaPromoLimpaLi;
    readonly permitirBaixar?: boolean;
    readonly memoria?: ReadonlyMap<string, EnviadoPrecoLi>;
  } = {},
) {
  return classificarLotePrecoLi({
    perguntas,
    resposta: r,
    forma: o.forma ?? FORMA_PROMO_LIMPA_LI.nulo,
    permitirBaixar: o.permitirBaixar ?? false,
    memoria: o.memoria ?? new Map(),
  });
}

const contador = (r: ReturnType<typeof classificar>, nome: string) => r.contadores.get(nome) ?? 0;

/** The verdict of one id: reflected, refused (not lowered) or a candidate. */
function veredicto(
  alvo: { readonly c: number; readonly q: number | null },
  cheio: string | number | null,
  promocional: string | number | null,
  o: { readonly forma?: FormaPromoLimpaLi; readonly permitirBaixar?: boolean } = {},
): 'refletido' | 'nao-baixado' | 'candidato' | 'outro' {
  const r = classificar(
    [pergunta('1001', alvo.c, alvo.q)],
    umaLinha('1001', cheio, promocional),
    o,
  );
  if (contador(r, C.refletidos) === 1) return 'refletido';
  if (contador(r, C.naoBaixados) === 1) return 'nao-baixado';
  if (contador(r, C.candidatos) === 1) return 'candidato';
  return 'outro';
}

const memoriaDe = (...linhas: EnviadoPrecoLi[]) => new Map(linhas.map((l) => [l.i, l]));

/* -------------------------------------------------------------------------- */
/*                                  The batch                                 */
/* -------------------------------------------------------------------------- */

describe('proximoLotePrecoLi — the batch over the buckets', () => {
  it('from {0, null}: bucket 00’s askable ids in NUMERIC order, then bucket 01’s', () => {
    // 1024, 1056 and 2048 sit in bucket 00; 1025 in 01.
    const mapa = baldesDe({
      '2048': valida('p3', { c: 1111, q: null }),
      '1056': valida('p2', { c: 1111, q: null }),
      '1025': valida('p4', { c: 1111, q: null }),
      '1024': valida('p1', { c: 1111, q: null }),
    });
    const r = lote(mapa, cursor());
    expect(ids(r.perguntas)).toEqual(['1024', '1056', '2048', '1025']);
    expect(r.perguntas[0]).toEqual({
      idLi: '1024',
      produtoId: 'p1',
      alvo: { c: 1111, q: null },
      anterior: null,
    });
  });

  it('⚠️ NEAR-MISS: ids of different lengths in one bucket are ordered numerically, never lexically', () => {
    // 9, 41 and 1001 are all bucket 09; lexically '1001' < '41' < '9'.
    const mapa = baldesDe({
      '1001': valida('a', { c: 1111, q: null }),
      '41': valida('b', { c: 1111, q: null }),
      '9': valida('c', { c: 1111, q: null }),
    });
    expect(ids(lote(mapa, cursor()).perguntas)).toEqual(['9', '41', '1001']);
  });

  it('a resume at bucket 13 after X asks the next askable after X — never X, never one before', () => {
    // 13, 45, 77 and 1037 are bucket 13; 14 is bucket 14.
    const mapa = baldesDe({
      '13': valida('a', { c: 1111, q: null }),
      '45': valida('b', { c: 1111, q: null }),
      '77': valida('c', { c: 1111, q: null }),
      '1037': valida('d', { c: 1111, q: null }),
      '14': valida('e', { c: 1111, q: null }),
      '12': valida('f', { c: 1111, q: null }),
    });
    expect(ids(lote(mapa, cursor({ balde: 13, apos: '45' })).perguntas)).toEqual([
      '77',
      '1037',
      '14',
    ]);
  });

  it('`lote` bounds the batch, which may span buckets', () => {
    const mapa = baldesDe({
      '1024': valida('a', { c: 1111, q: null }),
      '1025': valida('b', { c: 1111, q: null }),
      '1026': valida('c', { c: 1111, q: null }),
      '1027': valida('d', { c: 1111, q: null }),
    });
    expect(ids(lote(mapa, cursor({ lote: 3 })).perguntas)).toEqual(['1024', '1025', '1026']);
  });

  it('NEVER asked: a held target, a parent, an ambiguous id, a duplicate, an unsupported shape; a valid entry with no target is counted semAlvo', () => {
    const mapa = baldesDe({
      '1024': valida('r', { r: 'sem-preco' }),
      '1025': { p: 'pai', f: FLAG_ENTRADA_PRECO_LI.pai },
      '1026': { p: 'amb', f: FLAG_ENTRADA_PRECO_LI.ambiguo },
      '1027': { p: 'dup', f: FLAG_ENTRADA_PRECO_LI.duplicado },
      '1028': { p: 'ns', f: FLAG_ENTRADA_PRECO_LI.naoSuportado },
      '1029': valida('sem', null),
      '1030': valida('ok', { c: 2222, q: 1111 }),
    });
    const r = lote(mapa, cursor());
    expect(ids(r.perguntas)).toEqual(['1030']);
    expect(r.passados).toEqual({ semAlvo: ['1029'], baldesDeOutraExecucao: [] });
  });

  it('a bucket of another run: its ids never asked, the bucket passed', () => {
    const mapa = baldesDe(
      {
        '1024': valida('a', { c: 1111, q: null }),
        '1025': valida('b', { c: 1111, q: null }),
        '1026': valida('c', { c: 1111, q: null }),
      },
      ['01'],
    );
    const r = lote(mapa, cursor());
    expect(ids(r.perguntas)).toEqual(['1024', '1026']);
    expect(r.passados.baldesDeOutraExecucao).toEqual(['01']);
  });

  it('⚠️ a bucket of another run is never asked even when its view carries entries', () => {
    const mapa = baldesDe({ '1024': valida('a', { c: 1111, q: null }) });
    mapa.set('01', {
      id: '01',
      desteRun: false,
      e: new Map([['1025', valida('velho', { c: 2222, q: null })]]),
    });
    const r = lote(mapa, cursor());
    expect(ids(r.perguntas)).toEqual(['1024']);
    expect(r.passados.baldesDeOutraExecucao).toEqual([]);
    expect(lote(mapa, cursor({ apos: '1024' })).passados.baldesDeOutraExecucao).toEqual(['01']);
  });

  it('a missing bucket asks for a load: at most a window of consecutive missing buckets, from the first', () => {
    const mapa = baldesDe({ '1024': valida('a', { c: 1111, q: null }) });
    for (const id of ['01', '02', '03', '04', '05', '06']) mapa.delete(id);
    expect(proximoLotePrecoLi((id) => mapa.get(id), cursor())).toEqual({
      tipo: 'faltam-baldes',
      baldes: ['01', '02', '03', '04'],
    });
    expect(JANELA_BALDES_LEITURA_PRECO_LI).toBe(4);
    // The window stops at the first bucket already held.
    mapa.set('03', { id: '03', desteRun: true, e: new Map() });
    expect(proximoLotePrecoLi((id) => mapa.get(id), cursor({ balde: 1 }))).toEqual({
      tipo: 'faltam-baldes',
      baldes: ['01', '02'],
    });
    // ⚠️ NEAR-MISS: a full batch before the missing bucket needs no load.
    expect(proximoLotePrecoLi((id) => mapa.get(id), cursor({ lote: 1 }))).toMatchObject({
      tipo: 'lote',
    });
  });

  it('nothing askable left ⇒ no question, and every trailing non-askable entry passed (to the end)', () => {
    const mapa = baldesDe(
      { '1024': valida('a', { c: 1111, q: null }), '1060': valida('x', null) },
      ['31'],
    );
    const r = lote(mapa, cursor({ balde: 0, apos: '1024' }));
    expect(r.perguntas).toEqual([]);
    // 1060 is bucket 04.
    expect(r.passados).toEqual({ semAlvo: ['1060'], baldesDeOutraExecucao: ['31'] });
  });

  it('passados stop at the LAST id asked; a halved span’s are a subset of the full span’s (recomputed, never accumulated)', () => {
    const mapa = baldesDe(
      {
        '1024': valida('a', { c: 1111, q: null }),
        '1025': valida('x1', null),
        '1026': valida('b', { c: 1111, q: null }),
        '1027': valida('x2', null),
        '1028': valida('c', { c: 1111, q: null }),
        '1029': valida('x3', null),
      },
      ['06'],
    );
    const inteiro = lote(mapa, cursor({ lote: 3 }));
    expect(ids(inteiro.perguntas)).toEqual(['1024', '1026', '1028']);
    expect(inteiro.passados).toEqual({ semAlvo: ['1025', '1027'], baldesDeOutraExecucao: [] });
    const metade = lote(mapa, cursor({ lote: 1 }));
    expect(ids(metade.perguntas)).toEqual(['1024']);
    expect(metade.passados).toEqual({ semAlvo: [], baldesDeOutraExecucao: [] });
    const dois = lote(mapa, cursor({ lote: 2 }));
    expect(dois.passados.semAlvo).toEqual(['1025']);
  });

  it('a finished cursor asks nothing', () => {
    const c = cursor({ balde: 32, apos: null });
    expect(leituraTerminadaPrecoLi(c)).toBe(true);
    expect(leituraTerminadaPrecoLi(cursor({ balde: 31 }))).toBe(false);
    expect(lote(baldesDe({ '1024': valida('a', { c: 1111, q: null }) }), c).perguntas).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                              The classification                            */
/* -------------------------------------------------------------------------- */

describe('classificarLotePrecoLi — reflected, refused or a candidate', () => {
  it("EQUAL: the full price `'11.0000'` for 1100 centavos is reflected", () => {
    expect(veredicto({ c: 1100, q: null }, '11.0000', null)).toBe('refletido');
    expect(veredicto({ c: 1100, q: 2222 }, '11.0000', '22.2200')).toBe('refletido');
  });

  it.each([null, '0.0000', 0, '0.00'])('EQUAL: %j after a clear is reflected under nulo', (p) => {
    expect(veredicto({ c: 1100, q: null }, '11.0000', p)).toBe('refletido');
  });

  it("⚠️ NEAR-MISS: after a clear, `'0.0100'` is a candidate", () => {
    expect(veredicto({ c: 1100, q: null }, '11.0000', '0.0100')).toBe('candidato');
  });

  it('⚠️ NEAR-MISS: a promotion equal to the full price is a candidate under nulo', () => {
    expect(veredicto({ c: 1100, q: null }, '11.0000', '11.0000')).toBe('candidato');
    expect(
      veredicto({ c: 1100, q: null }, '11.0000', '11.0000', { forma: FORMA_PROMO_LIMPA_LI.zero }),
    ).toBe('candidato');
  });

  it('EQUAL: a promotion equal to the full price is reflected under igual-cheio', () => {
    expect(
      veredicto({ c: 1100, q: null }, '11.0000', '11.0000', {
        forma: FORMA_PROMO_LIMPA_LI.igualCheio,
      }),
    ).toBe('refletido');
  });

  it('⚠️ NEAR-MISS: one centavo off either leaf is a candidate', () => {
    // Below the target (a raise): candidates for any conta.
    expect(veredicto({ c: 1100, q: 500 }, '10.9900', '5.0000')).toBe('candidato');
    expect(veredicto({ c: 1100, q: 500 }, '11.0000', '4.9900')).toBe('candidato');
    // Above it (a lowering): never reflected — a candidate only where lowering is allowed.
    expect(veredicto({ c: 1100, q: 500 }, '11.0100', '5.0000')).toBe('nao-baixado');
    expect(veredicto({ c: 1100, q: 500 }, '11.0100', '5.0000', { permitirBaixar: true })).toBe(
      'candidato',
    );
    expect(veredicto({ c: 1100, q: 500 }, '11.0000', '5.0100', { permitirBaixar: true })).toBe(
      'candidato',
    );
    // The truncation of a promotion is not the promotion.
    expect(veredicto({ c: 3000, q: 2222 }, '30.0000', '22')).toBe('candidato');
  });

  it('no-lower: a lower full price and a NEW promotion are refused; a clear never is; an allowed conta sends them', () => {
    expect(veredicto({ c: 4999, q: null }, '50.0000', null)).toBe('nao-baixado');
    expect(veredicto({ c: 5000, q: 4000 }, '50.0000', null)).toBe('nao-baixado');
    expect(veredicto({ c: 5000, q: null }, '50.0000', '40.0000')).toBe('candidato');
    expect(veredicto({ c: 4999, q: null }, '50.0000', null, { permitirBaixar: true })).toBe(
      'candidato',
    );
  });

  it('an EVALUATED id keeps no memory row: a reflected id and a refused lowering each drop theirs', () => {
    const memoria = memoriaDe({ i: '1001', h: '1111:0:2222:0', n: 3 });
    const refletido = classificar(
      [pergunta('1001', 1111, null)],
      umaLinha('1001', '11.1100', null),
      { memoria },
    );
    expect(contador(refletido, C.refletidos)).toBe(1);
    expect(refletido.mantidos).toEqual([]);
    const recusado = classificar(
      [pergunta('1001', 4999, null)],
      umaLinha('1001', '50.0000', null),
      { memoria },
    );
    expect(contador(recusado, C.naoBaixados)).toBe(1);
    expect(recusado.mantidos).toEqual([]);
  });

  it('a refused lowering is sampled by its ERP produto and counted avaliados', () => {
    const r = classificar([pergunta('1001', 4999, null)], umaLinha('1001', '50.0000', null));
    expect(r.naoBaixados).toEqual(['prod-1001']);
    expect(r.candidatos).toEqual([]);
    expect(contador(r, C.avaliados)).toBe(1);
    expect(contador(r, C.baixadosNoErp)).toBe(0);
  });

  it('baixadosNoErp: the previous target ABOVE this one ⇒ counted; ⚠️ NEAR-MISS equal, absent or held ⇒ not', () => {
    const conta = (anterior: AlvoSnapshotPrecoLi | null) =>
      contador(
        classificar([pergunta('1001', 4999, null, anterior)], umaLinha('1001', '50.0000', null)),
        C.baixadosNoErp,
      );
    expect(conta({ c: 6000, q: null })).toBe(1);
    expect(conta({ c: 5000, q: 4999 })).toBe(1);
    expect(conta({ c: 4999, q: null })).toBe(0);
    // The ERP target ROSE (its promotion ended): no lowering of the ERP's own.
    expect(conta({ c: 4999, q: 3000 })).toBe(0);
    expect(conta(null)).toBe(0);
    expect(conta({ r: 'sem-preco' })).toBe(0);
  });

  it('a candidate: d is the buyer price of the target minus the store’s, in centavos — positive is under-priced in the store', () => {
    const s = classificar(
      [pergunta('1001', 5000, null), pergunta('1003', 3000, null)],
      resposta(
        ['1001', '1003'],
        [
          linhaPrecoLi(1001, { cheio: '40.0000', promocional: '35.0000' }),
          linhaPrecoLi(1003, { cheio: '40.0000', promocional: null }),
        ],
      ),
      { permitirBaixar: true },
    );
    expect(s.candidatos.map((c) => [c.i, c.p, c.d])).toEqual([
      ['1001', 'prod-1001', 1500],
      ['1003', 'prod-1003', -1000],
    ]);
  });

  it('an EMPTY store price reads as 0: d is the target’s buyer price', () => {
    const r = classificar([pergunta('1001', 1234, 999)], umaLinha('1001', null, null));
    expect(r.candidatos.map((c) => c.d)).toEqual([999]);
  });

  it('h is the shared non-convergence key of the target and the store row', () => {
    const r = classificar([pergunta('1001', 5000, 4500)], umaLinha('1001', '40.0000', '0.0000'));
    expect(r.candidatos[0]?.h).toBe(
      assinaturaEnvioPrecoLi(
        { cheioCentavos: 5000, promo: { centavos: 4500 } },
        { cheio: '40.0000', promocional: '0.0000' },
      ),
    );
  });

  it('pedidos counts every id of an answered call', () => {
    const r = classificar(
      [pergunta('1001', 1111, null), pergunta('1002', 1111, null)],
      resposta(['1001', '1002'], [linhaPrecoLi(1001)], ['1002']),
    );
    expect(contador(r, C.pedidos)).toBe(2);
  });
});

describe('classificarLotePrecoLi — ids the answer does not let it read', () => {
  const memoria = memoriaDe(
    { i: '1001', h: '1111:0:2222:0', n: 1 },
    { i: '1002', h: '1111:0:2222:0', n: 2 },
    { i: '1003', h: '1111:0:3333:0', n: 1 },
    { i: '1004', h: '1111:0:4444:0', n: 2 },
  );
  const perguntas = ['1001', '1002', '1003', '1004', '1005'].map((id) => pergunta(id, 1111, null));
  // 1001 not found, 1002 unanswered, 1003 unreadable, 1004 answered twice, 1005 not found and
  // with no memory row.
  const r = classificar(
    perguntas,
    resposta(
      ['1001', '1002', '1003', '1004', '1005'],
      [
        linhaPrecoLi(1003, { cheio: 'abc' } as Partial<LinhaPrecoInventadaLi>),
        linhaPrecoLi(1004),
        linhaPrecoLi(1004),
      ],
      ['1001', '1005'],
    ),
    { memoria },
  );

  it('never a candidate, never "no row": each its own counter', () => {
    expect(r.candidatos).toEqual([]);
    expect(contador(r, C.naoEncontrados)).toBe(2);
    expect(contador(r, C.semResposta)).toBe(1);
    expect(contador(r, C.ilegiveis)).toBe(1);
    expect(contador(r, C.repetidos)).toBe(1);
    expect(contador(r, C.avaliados)).toBe(0);
    expect(r.anomalias.naoEncontrados).toEqual(['1001', '1005']);
    expect(r.anomalias.semResposta).toEqual(['1002']);
    expect(r.anomalias.ilegiveis).toEqual([{ idLi: '1003', campos: ['cheio'] }]);
    expect(r.anomalias.repetidos).toEqual(['1004']);
  });

  it('⚠️ NEAR-MISS: an unanswered id is never counted not-found', () => {
    const s = classificar(
      [pergunta('1002', 1111, null)],
      resposta(['1002', '1001'], [linhaPrecoLi(1001)]),
    );
    expect(contador(s, C.semResposta)).toBe(1);
    expect(contador(s, C.naoEncontrados)).toBe(0);
  });

  it('their memory rows are KEPT unchanged; ⚠️ NEAR-MISS an id with no memory row keeps nothing', () => {
    expect(r.mantidos).toEqual([...memoria.values()]);
    expect(r.mantidos.map((m) => m.i)).not.toContain('1005');
  });

  it('a row whose current price cannot be read is unevaluated: kept, not avaliados (forged — the wire refuses such a row)', () => {
    const forjada: LeituraSetPrecoLi = {
      resultados: [
        {
          id: '1001',
          resultado: {
            tipo: 'linha',
            linha: { produto: '/api/v1/produto/1001', cheio: 'abc', promocional: null },
          } as { tipo: 'linha'; linha: PrecoProdutoLinhaLi },
        },
      ],
      contabilizados: 1,
      naoPedidos: [],
      semProduto: [],
      naoEncontradosIlegiveis: [],
    };
    const s = classificar([pergunta('1001', 1111, null)], forjada, { memoria });
    expect(contador(s, C.atualIlegivel)).toBe(1);
    expect(contador(s, C.avaliados)).toBe(0);
    expect(s.mantidos).toEqual([memoria.get('1001')]);
  });

  it('the answer-level anomalies: an id not asked, a row naming no produto, a not_found element that is no id', () => {
    const s = classificar(
      [pergunta('1001', 1111, null)],
      resposta(
        ['1001'],
        [linhaPrecoLi(1001), linhaPrecoLi(1009), { cheio: null, promocional: null }],
        ['01001'],
      ),
    );
    expect(contador(s, C.naoPedidos)).toBe(1);
    expect(contador(s, C.semProduto)).toBe(1);
    expect(contador(s, C.naoEncontradosIlegiveis)).toBe(1);
    expect(s.anomalias.naoPedidos).toEqual(['1009']);
  });
});

/* -------------------------------------------------------------------------- */
/*                              The byte-capped lists                          */
/* -------------------------------------------------------------------------- */

const cand = (i: string, d: number, p = `prod-${i}`): CandidatoPrecoLi => ({
  i,
  p,
  d,
  h: '1111:0:2222:0',
});
const mem = (i: string): EnviadoPrecoLi => ({ i, h: '1111:0:2222:0', n: 1 });
const bytes = (...linhas: readonly object[]) =>
  linhas.reduce((s, l) => s + bytesArmazenadosLi(l), 0);

describe('ListaCandidatosPrecoLi — the byte cap', () => {
  it('the row oracle: 51 + |i| + |p| + |h| and 48 + |i| + |h| — the shared measure', () => {
    expect(bytesArmazenadosLi(cand('1001', 5))).toBe(51 + 4 + 9 + 13);
    expect(bytesArmazenadosLi(mem('1001'))).toBe(48 + 4 + 13);
  });

  it('the order: d descending, then the id numerically; a re-sighting REPLACES the row', () => {
    const l = new ListaCandidatosPrecoLi({ candidatos: [], mantidos: [] });
    l.aplicar(0, { mantidos: [], candidatos: [cand('41', 5), cand('9', 5), cand('1001', 7)] });
    l.aplicar(0, { mantidos: [], candidatos: [cand('9', -1)] });
    expect(l.lista().candidatos.map((c) => [c.i, c.d])).toEqual([
      ['1001', 7],
      ['41', 5],
      ['9', -1],
    ]);
    expect(ordemCandidatoPrecoLi(cand('9', 5), cand('41', 5))).toBeLessThan(0);
  });

  it('exactly `limite` fits; one byte over drops the LOWEST-ordered candidate, counted', () => {
    const alto = cand('1001', 900);
    const baixo = cand('1002', -900);
    const justo = 100 + bytes(alto, baixo);
    const cabe = new ListaCandidatosPrecoLi({ candidatos: [], mantidos: [], limite: justo });
    expect(cabe.aplicar(100, { mantidos: [], candidatos: [baixo, alto] })).toEqual({
      tipo: 'aplicado',
      descartados: 0,
    });
    const apertado = new ListaCandidatosPrecoLi({
      candidatos: [],
      mantidos: [],
      limite: justo - 1,
    });
    expect(apertado.aplicar(100, { mantidos: [], candidatos: [baixo, alto] })).toEqual({
      tipo: 'aplicado',
      descartados: 1,
    });
    expect(apertado.lista().candidatos).toEqual([alto]);
    expect(100 + apertado.bytes()).toBeLessThanOrEqual(justo - 1);
  });

  it('every candidate dropped by a call is ordered below every one it keeps', () => {
    const linhas = Array.from({ length: 50 }, (_, k) => cand(String(1000 + k), (k * 37) % 23));
    const l = new ListaCandidatosPrecoLi({ candidatos: [], mantidos: [], limite: 2_000 });
    const r = l.aplicar(0, { mantidos: [], candidatos: linhas });
    expect(r.tipo).toBe('aplicado');
    const mantidos = l.lista().candidatos;
    const fora = linhas.filter((c) => !l.temCandidato(c.i));
    expect(fora.length).toBeGreaterThan(0);
    const ultimoMantido = mantidos.at(-1);
    for (const c of fora) {
      expect(ultimoMantido === undefined || ordemCandidatoPrecoLi(ultimoMantido, c) < 0).toBe(true);
    }
  });

  it('⚠️ NEAR-MISS: the cap counts `base` (the memory and the samples) — the same rows fit with a small base and not with a big one', () => {
    const linhas = [cand('1001', 1), cand('1002', 2)];
    const limite = 10_000;
    const pequena = new ListaCandidatosPrecoLi({ candidatos: [], mantidos: [], limite });
    expect(pequena.aplicar(1_000, { mantidos: [], candidatos: linhas })).toEqual({
      tipo: 'aplicado',
      descartados: 0,
    });
    const grande = new ListaCandidatosPrecoLi({ candidatos: [], mantidos: [], limite });
    expect(
      grande.aplicar(limite - bytes(linhas[0] ?? {}) + 1, { mantidos: [], candidatos: linhas }),
    ).toMatchObject({ tipo: 'aplicado', descartados: 2 });
  });

  it('the kept rows go in FIRST; candidates are dropped to make room for them', () => {
    const c1 = cand('1001', 5);
    const c2 = cand('1002', 1);
    const m = mem('1003');
    const limite = bytes(c1, m);
    const l = new ListaCandidatosPrecoLi({ candidatos: [c1, c2], mantidos: [], limite });
    expect(l.aplicar(0, { mantidos: [m], candidatos: [] })).toEqual({
      tipo: 'aplicado',
      descartados: 1,
    });
    expect(l.lista()).toEqual({ candidatos: [c1], mantidos: [m] });
  });

  it('raiz-cheia: the kept rows alone do not fit ⇒ NOTHING of the call applied', () => {
    const c1 = cand('1001', 5);
    const l = new ListaCandidatosPrecoLi({ candidatos: [c1], mantidos: [], limite: 1_000 });
    const r = l.aplicar(1_000 - bytes(mem('1002')) + 1, {
      mantidos: [mem('1002')],
      candidatos: [cand('1003', 9)],
    });
    expect(r).toEqual({ tipo: 'raiz-cheia', bytes: 1_001, limite: 1_000 });
    expect(l.lista()).toEqual({ candidatos: [c1], mantidos: [] });
  });

  it('⚠️ NEAR-MISS: kept rows landing EXACTLY at the bound fit — applied, the call’s candidate dropped for them', () => {
    const m = mem('1002');
    const l = new ListaCandidatosPrecoLi({ candidatos: [], mantidos: [], limite: 1_000 });
    expect(l.aplicar(1_000 - bytes(m), { mantidos: [m], candidatos: [cand('1003', 9)] })).toEqual({
      tipo: 'aplicado',
      descartados: 1,
    });
    expect(l.lista()).toEqual({ candidatos: [], mantidos: [m] });
  });

  it('never an id in both lists, and one row per id', () => {
    const l = new ListaCandidatosPrecoLi({ candidatos: [], mantidos: [] });
    l.aplicar(0, { mantidos: [], candidatos: [cand('1001', 1)] });
    l.aplicar(0, { mantidos: [mem('1001'), mem('1001')], candidatos: [] });
    expect(l.lista()).toEqual({ candidatos: [], mantidos: [mem('1001')] });
    l.aplicar(0, { mantidos: [], candidatos: [cand('1001', 2)] });
    expect(l.lista()).toEqual({ candidatos: [cand('1001', 2)], mantidos: [] });
    expect(l.bytes()).toBe(bytes(cand('1001', 2)));
  });

  it('the bound is the document bound less the reserve, and the reserve holds a synthetic worst of what the root still gains after the last check', () => {
    expect(LIMITE_BYTES_LISTAS_PRECO_LI).toBe(867_232);
    expect(LIMITE_BYTES_LISTAS_PRECO_LI).toBe(
      MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI - FOLGA_BYTES_RAIZ_PRECO_LI,
    );
    // 100 counter names of the schema's longest (64 characters), counted in the run's counters AND
    // in the end's copy; two tabela ids at the schema's 1 500-byte bound; one call's sample of 100
    // ids of 72 characters; the cursor.
    const contadores = Object.fromEntries(
      Array.from({ length: 100 }, (_, k) => [`c${String(k).padStart(63, '0')}`, 2 ** 52]),
    );
    const tabela = 'x'.repeat(1_500);
    const fim = {
      execucaoId: RUN_B,
      iniciadoEmMs: 2 ** 52,
      concluidoEmMs: 2 ** 52,
      tabelas: { normal: tabela, promocional: tabela },
      contadores,
    };
    const amostra = Array.from({ length: 100 }, (_, k) => `li-sku-${String(k).padStart(65, '0')}`);
    const pior =
      bytesArmazenadosLi(contadores) +
      bytesDoCampoLi('ultimoReconcilePreco', fim) +
      bytesArmazenadosLi(amostra) +
      bytesDoCampoLi('reconcilePreco', cursor({ apos: '9'.repeat(15), balde: 31 }));
    expect(pior).toBeGreaterThan(20_000);
    expect(pior).toBeLessThanOrEqual(FOLGA_BYTES_RAIZ_PRECO_LI);
  });
});

/* -------------------------------------------------------------------------- */
/*                         The anomaly bound and halving                      */
/* -------------------------------------------------------------------------- */

describe('the anomaly bound', () => {
  it('max(50, 2 % of the ids asked); ⚠️ NEAR-MISS not 50 at 4 000', () => {
    expect(limiteLeituraSuspeitaPrecoLi(0)).toBe(50);
    expect(limiteLeituraSuspeitaPrecoLi(100)).toBe(50);
    expect(limiteLeituraSuspeitaPrecoLi(2_500)).toBe(50);
    expect(limiteLeituraSuspeitaPrecoLi(2_550)).toBe(51);
    expect(limiteLeituraSuspeitaPrecoLi(4_000)).toBe(80);
  });

  it('the 2 % share is rounded DOWN: 2 549 asked ⇒ 50 (50.98), 2 551 ⇒ 51 (51.02), 2 599 ⇒ 51 (51.98)', () => {
    expect(limiteLeituraSuspeitaPrecoLi(2_549)).toBe(50);
    expect(limiteLeituraSuspeitaPrecoLi(2_551)).toBe(51);
    expect(limiteLeituraSuspeitaPrecoLi(2_599)).toBe(51);
  });
});

describe('the cursor of the run and the halving transitions', () => {
  it('this run’s cursor is resumed; another run’s is replaced by a new one at bucket 0', () => {
    const meu = cursor({ balde: 13, apos: '45', lote: 25 });
    expect(cursorDoRunPrecoLi(meu, RUN_A, 9_999)).toBe(meu);
    expect(cursorDoRunPrecoLi(null, RUN_A, 9_999)).toEqual({
      execucaoId: RUN_A,
      balde: 0,
      apos: null,
      lote: 100,
      iniciadoEmMs: 9_999,
    });
  });

  it('⚠️ NEAR-MISS: a stored cursor of ANOTHER run at the same bucket and apos is still replaced', () => {
    const alheio = cursor({ execucaoId: RUN_B, balde: 13, apos: '45' });
    expect(cursorDoRunPrecoLi(alheio, RUN_A, 9_999)).toEqual(
      cursor({ balde: 0, apos: null, iniciadoEmMs: 9_999 }),
    );
  });

  it('an answered call: the cursor past its last id, lote doubled up to the bound — 50 ⇒ 100, 100 ⇒ 100 (never 200)', () => {
    const ultimo = pergunta('1037', 1111, null);
    expect(cursorAposRespostaLi(cursor({ lote: 50 }), ultimo)).toEqual(
      cursor({ balde: 13, apos: '1037', lote: 100 }),
    );
    expect(cursorAposRespostaLi(cursor({ lote: 100 }), ultimo).lote).toBe(100);
    expect(cursorAposRespostaLi(cursor({ lote: 3 }), ultimo).lote).toBe(6);
  });

  it('a failing batch halves from the CALL’s size: 100 ⇒ 50; a tail of 30 under lote 100 ⇒ 15', () => {
    const muitas = (n: number) =>
      Array.from({ length: n }, (_, k) => pergunta(String(1024 + k), 1111, null));
    expect(
      decidirFalhaDeLotePrecoLi({ cursor: cursor(), perguntas: muitas(100), puladosAntes: 0 }),
    ).toEqual({ tipo: 'metade', cursor: cursor({ lote: 50 }) });
    expect(
      decidirFalhaDeLotePrecoLi({
        cursor: cursor({ balde: 4, apos: '1028' }),
        perguntas: muitas(30),
        puladosAntes: 1,
      }),
    ).toEqual({ tipo: 'metade', cursor: cursor({ balde: 4, apos: '1028', lote: 15 }) });
    expect(
      decidirFalhaDeLotePrecoLi({ cursor: cursor(), perguntas: muitas(3), puladosAntes: 0 }),
    ).toEqual({ tipo: 'metade', cursor: cursor({ lote: 1 }) });
  });

  it('a lone failing id: the first is SKIPPED (cursor past it, lote 100); a second ENDS the read, NOT settled', () => {
    const so = pergunta('1037', 1111, null);
    expect(
      decidirFalhaDeLotePrecoLi({
        cursor: cursor({ lote: 1, apos: null }),
        perguntas: [so],
        puladosAntes: 0,
      }),
    ).toEqual({
      tipo: 'pular',
      cursor: cursor({ balde: 13, apos: '1037', lote: 100 }),
      pergunta: so,
    });
    expect(
      decidirFalhaDeLotePrecoLi({ cursor: cursor({ lote: 1 }), perguntas: [so], puladosAntes: 1 }),
    ).toEqual({ tipo: 'interromper', pergunta: so });
    expect(() =>
      decidirFalhaDeLotePrecoLi({ cursor: cursor(), perguntas: [], puladosAntes: 0 }),
    ).toThrow(TypeError);
  });
});
