import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { incidenteCollection } from '@delfrance/data/admin/collections';
import { ORIGEM_INCIDENTE, TIPO_INCIDENTE } from '@delfrance/schemas';

import { makePedidoIdAmazon } from '../pedidos/orderIds';
import { FakeDb, asDb, grpc, uniao } from '../testing/fakeDb';
import {
  AGORA_MS,
  AMBIENTE_DESLIGADO,
  AMBIENTE_LIGADO,
  type ChamadaFetch,
  DIA_MS,
  caminhoCredencial,
  SPID_A,
  SPID_B,
  espiaoDeFetch,
  loggerEspiao,
  respostaJson,
  seedConta,
  seedCredencial,
} from '../testing/fixtures';
import {
  type DevolucaoDoPedidoAmazon,
  agruparDevolucoesAmazon,
  salvarCodigosDevolucaoAmazon,
} from './codigosDevolucao';
import {
  INTERVALO_STATUS_MS,
  ORCAMENTO_DEVOLUCOES_MS,
  sincronizarDevolucoesAmazon,
} from './sincronizarDevolucoes';

/** PLACEHOLDERS ONLY (public repository): every order id and code here is invented. */
const CONTA = 'conta-a';
const PEDIDO_1 = '700-0000001-0000001';
const PEDIDO_2 = '700-0000002-0000002';
const CODIGO_1 = 'XX000000001BR';
const CODIGO_2 = 'XX000000002BR';
const RMA_1 = 'DTESTE000001';
const URL_RELATORIO = 'https://example-bucket.s3.amazonaws.com/relatorio?X-Amz-Signature=0000';

const caminhoPedido = (orderId: string, conta = CONTA) =>
  `pedidos/${makePedidoIdAmazon(conta, orderId)}`;
const caminhoIncidente = (orderId: string, conta = CONTA) =>
  `${caminhoPedido(orderId, conta)}/incidentes/amz-devolucao`;

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
});

/* -------------------------------------------------------------------------- */

describe('agruparDevolucoesAmazon', () => {
  it('★ one entry per ORDER: two items share a code once, two labels keep both', () => {
    const linha = (rastreio: string, rma = RMA_1) => ({ orderId: PEDIDO_1, rastreio, rma });
    expect(
      agruparDevolucoesAmazon([linha(CODIGO_1), linha(CODIGO_1), linha(CODIGO_2, '')]),
    ).toEqual({
      devolucoes: [{ orderId: PEDIDO_1, codigos: [CODIGO_1, RMA_1, CODIGO_2] }],
      linhasIgnoradas: 0,
    });
  });

  it('stores a Correios code as the search looks it up, whatever its case', () => {
    const { devolucoes } = agruparDevolucoesAmazon([
      { orderId: PEDIDO_1, rastreio: ` ${CODIGO_1.toLowerCase()} `, rma: '' },
    ]);
    expect(devolucoes[0]?.codigos).toEqual([CODIGO_1]);
  });

  it('★ counts, and never keeps, a row with no code or no Amazon order id', () => {
    expect(
      agruparDevolucoesAmazon([
        { orderId: PEDIDO_1, rastreio: '', rma: ' ' },
        { orderId: '', rastreio: CODIGO_1, rma: '' },
        { orderId: `${PEDIDO_1}9`, rastreio: CODIGO_1, rma: '' },
      ]),
    ).toEqual({ devolucoes: [], linhasIgnoradas: 3 });
  });
});

/* -------------------------------------------------------------------------- */

describe('salvarCodigosDevolucaoAmazon', () => {
  const salvar = (codigos: string[], orderId = PEDIDO_1) =>
    salvarCodigosDevolucaoAmazon(
      asDb(db),
      CONTA,
      { orderId, codigos } satisfies DevolucaoDoPedidoAmazon,
      { uniao, agora: () => AGORA_MS },
    );

  it('★ creates ONE incidente that never blocks the pedido, stamped in µs', async () => {
    db.seed(caminhoPedido(PEDIDO_1), { numero: 1 });
    expect(await salvar([CODIGO_1, RMA_1])).toBe('criado');
    const doc = db.ler(caminhoIncidente(PEDIDO_1));
    expect(doc).toMatchObject({
      origem: ORIGEM_INCIDENTE.outros,
      tipo: TIPO_INCIDENTE.outros,
      subtipo: 'amz-devolucao',
      timestamp: AGORA_MS * 1000,
      ultimaModificacao: AGORA_MS * 1000,
      codigosDevolucao: [CODIGO_1, RMA_1],
    });
    expect(() => incidenteCollection.parse(doc)).not.toThrow();
  });

  it('★ a second run writes nothing; a new code is ADDED and touches no other field', async () => {
    db.seed(caminhoPedido(PEDIDO_1), { numero: 1 });
    await salvar([CODIGO_1, RMA_1]);
    const antes = db.ler(caminhoIncidente(PEDIDO_1));
    const escritas = db.escritas.length;
    expect(await salvar([CODIGO_1, RMA_1])).toBe('sem-novidade');
    expect(db.escritas).toHaveLength(escritas);

    expect(await salvar([CODIGO_1, CODIGO_2])).toBe('atualizado');
    expect(db.ler(caminhoIncidente(PEDIDO_1))).toEqual({
      ...antes,
      codigosDevolucao: [CODIGO_1, RMA_1, CODIGO_2],
    });
  });

  it('★ an order the ERP does not hold gets no orphan incidente', async () => {
    expect(await salvar([CODIGO_1])).toBe('sem-pedido');
    expect(db.escritas).toHaveLength(0);
  });

  it('★ losing the create to another run ADDS to its codes', async () => {
    db.seed(caminhoPedido(PEDIDO_1), { numero: 1 });
    db.antesDaProximaEscrita(caminhoIncidente(PEDIDO_1), () => {
      db.seed(caminhoIncidente(PEDIDO_1), { subtipo: 'do-outro', codigosDevolucao: [CODIGO_2] });
    });
    expect(await salvar([CODIGO_1])).toBe('atualizado');
    expect(db.ler(caminhoIncidente(PEDIDO_1))).toEqual({
      subtipo: 'do-outro',
      codigosDevolucao: [CODIGO_2, CODIGO_1],
    });
  });
});

/* -------------------------------------------------------------------------- */

describe('sincronizarDevolucoesAmazon', () => {
  const TEXTO = [
    'Order ID\tAmazon RMA ID\tTracking ID\tItem Name',
    `${PEDIDO_1}\t${RMA_1}\t${CODIGO_1}\tPRODUTO-SENTINELA`,
    `${PEDIDO_2}\t\t${CODIGO_2}\tPRODUTO-SENTINELA`,
  ].join('\n');

  /** A scripted Amazon: `status` is answered in order, the last one repeating. */
  function amazon(status: readonly (string | Response)[], texto = TEXTO) {
    let lidas = 0;
    return espiaoDeFetch((c: ChamadaFetch) => {
      const url = new URL(c.url);
      if (url.hostname.endsWith('.amazonaws.com')) return new Response(texto, { status: 200 });
      if (c.metodo === 'POST') return respostaJson(202, { reportId: '900001' });
      if (url.pathname.includes('/documents/')) return respostaJson(200, { url: URL_RELATORIO });
      const s = status[Math.min(lidas, status.length - 1)];
      lidas += 1;
      if (s instanceof Response) return s;
      return respostaJson(200, {
        processingStatus: s,
        ...(s === 'DONE' ? { reportDocumentId: 'doc-1' } : {}),
      });
    });
  }

  async function rodar(
    rede: ReturnType<typeof espiaoDeFetch>,
    ambiente = AMBIENTE_LIGADO,
  ): Promise<{ linhas: ReturnType<typeof loggerEspiao>['linhas']; esperadoMs: number }> {
    const { logger, linhas } = loggerEspiao();
    let agora = AGORA_MS;
    await sincronizarDevolucoesAmazon(asDb(db), {
      ambiente,
      logger,
      fetch: rede.fetch,
      uniao,
      agora: () => agora,
      esperar: (ms) => {
        agora += ms;
        return Promise.resolve();
      },
    });
    return {
      linhas: linhas.filter((l) => l.meta?.evento === 'devolucao'),
      esperadoMs: agora - AGORA_MS,
    };
  }

  function semear(conta = CONTA) {
    seedConta(db, conta, { selling_partner_id: conta === CONTA ? SPID_A : SPID_B });
    seedCredencial(db, conta);
  }

  it('★ asks for 59 days ending in the past, waits, and saves the codes of the orders it holds', async () => {
    semear();
    db.seed(caminhoPedido(PEDIDO_1), { numero: 1 });
    const corpos: string[] = [];
    const rede = amazon(['IN_QUEUE', 'IN_PROGRESS', 'DONE']);
    const fetch: typeof globalThis.fetch = (input, init) => {
      if (typeof init?.body === 'string') corpos.push(init.body);
      return rede.fetch(input, init);
    };
    const { linhas, esperadoMs } = await rodar({ ...rede, fetch });

    const corpo = z
      .object({ dataStartTime: z.string(), dataEndTime: z.string() })
      .parse(JSON.parse(corpos[0] ?? ''));
    expect(Date.parse(corpo.dataEndTime)).toBeLessThan(AGORA_MS);
    expect(Date.parse(corpo.dataStartTime)).toBe(AGORA_MS - 59 * DIA_MS);
    expect(esperadoMs).toBe(3 * INTERVALO_STATUS_MS);

    expect(db.ler(caminhoIncidente(PEDIDO_1))).toMatchObject({
      codigosDevolucao: [CODIGO_1, RMA_1],
    });
    expect(db.ler(caminhoIncidente(PEDIDO_2))).toBeUndefined();
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({
      nivel: 'info',
      meta: { conta: CONTA, resultado: 'lida', linhas: 2, criados: 1, semPedido: 1 },
    });
  });

  it('★ no log line carries an order id, a code, the RMA, a product or the download link', async () => {
    semear();
    db.seed(caminhoPedido(PEDIDO_1), { numero: 1 });
    const { logger, linhas } = loggerEspiao();
    await sincronizarDevolucoesAmazon(asDb(db), {
      ambiente: AMBIENTE_LIGADO,
      logger,
      fetch: amazon(['DONE']).fetch,
      uniao,
      agora: () => AGORA_MS,
      esperar: () => Promise.resolve(),
    });
    // ÂNCORA: the calls themselves were logged too.
    expect(linhas.length).toBeGreaterThan(3);
    const tudo = JSON.stringify(linhas);
    for (const segredo of [PEDIDO_1, CODIGO_1, RMA_1, 'PRODUTO-SENTINELA', 'X-Amz-Signature']) {
      expect(tudo).not.toContain(segredo);
    }
  });

  it('CANCELLED is "no returns", not a warning', async () => {
    semear();
    const { linhas } = await rodar(amazon(['CANCELLED']));
    expect(linhas[0]).toMatchObject({ nivel: 'info', meta: { resultado: 'sem-dados' } });
  });

  it.each<[string, readonly string[], string, string]>([
    ['FATAL', ['FATAL'], TEXTO, 'relatorio-falhou'],
    ['an unknown status', ['NOVO_STATUS'], TEXTO, 'relatorio-falhou'],
    ['a renamed column', ['DONE'], `Order ID\tCarrier code\n${PEDIDO_1}\tX`, 'relatorio-ilegivel'],
  ])('★ %s is a WARNING that names why', async (_nome, status, texto, motivo) => {
    semear();
    const { linhas } = await rodar(amazon(status, texto));
    expect(linhas[0]).toMatchObject({ nivel: 'warn', meta: { resultado: 'nao-lida', motivo } });
  });

  it('★ a report that never finishes ends inside the budget', async () => {
    semear();
    const { linhas, esperadoMs } = await rodar(amazon(['IN_PROGRESS']));
    expect(linhas[0]?.meta?.motivo).toBe('relatorio-nao-concluido');
    expect(esperadoMs).toBeLessThanOrEqual(ORCAMENTO_DEVOLUCOES_MS);
    expect(esperadoMs).toBeGreaterThan(ORCAMENTO_DEVOLUCOES_MS - 2 * INTERVALO_STATUS_MS);
  });

  it('★ the read switch off: one line, no Firestore read, no request', async () => {
    semear();
    const rede = amazon(['DONE']);
    await rodar(rede, AMBIENTE_DESLIGADO);
    expect(db.leituras).toHaveLength(0);
    expect(db.consultas).toHaveLength(0);
    expect(rede.chamadas).toHaveLength(0);
  });

  /** A run that must reject: what it rejected with, and its `devolucao` lines. */
  async function rodarComFalha(rede: ReturnType<typeof espiaoDeFetch>) {
    const { logger, linhas } = loggerEspiao();
    const [r] = await Promise.allSettled([
      sincronizarDevolucoesAmazon(asDb(db), {
        ambiente: AMBIENTE_LIGADO,
        logger,
        fetch: rede.fetch,
        uniao,
        agora: () => AGORA_MS,
        esperar: () => Promise.resolve(),
      }),
    ]);
    return {
      erro: r.status === 'rejected' ? (r.reason as unknown) : null,
      linhas: linhas.filter((l) => l.meta?.evento === 'devolucao'),
    };
  }

  it('★ one order that fails does not stop the conta’s others, and the line says so', async () => {
    semear();
    for (const p of [PEDIDO_1, PEDIDO_2]) db.seed(caminhoPedido(p), { numero: 1 });
    const erro = grpc(14, 'MENSAGEM-SENTINELA');
    db.falharLeitura(caminhoPedido(PEDIDO_1), erro);
    const r = await rodarComFalha(amazon(['DONE']));
    expect(r.erro).toBe(erro);
    expect(db.ler(caminhoIncidente(PEDIDO_2))).toBeDefined();
    expect(r.linhas).toHaveLength(1);
    expect(r.linhas[0]).toMatchObject({
      nivel: 'error',
      meta: { conta: CONTA, resultado: 'lida', criados: 1, falhas: 1, motivo: 'Firestore/14' },
    });
    expect(JSON.stringify(r.linhas)).not.toContain('MENSAGEM-SENTINELA');
  });

  it('★ every conta that fails leaves its OWN ERROR line, and the others still run', async () => {
    for (const conta of ['conta-a', 'conta-b', 'conta-c']) semear(conta);
    seedConta(db, 'conta-d', { ativo: false });
    db.seed(caminhoPedido(PEDIDO_1, 'conta-c'), { numero: 1 });
    const erro = grpc(14, 'UNAVAILABLE');
    db.falharLeitura(caminhoCredencial('conta-a'), erro);
    db.falharLeitura(caminhoCredencial('conta-b'), grpc(4, 'DEADLINE_EXCEEDED'));
    const rede = amazon(['DONE']);
    const r = await rodarComFalha(rede);
    expect(r.erro).toBe(erro);
    const porConta = Object.fromEntries(r.linhas.map((l) => [l.meta?.conta, [l.nivel, l.meta]]));
    expect(porConta).toMatchObject({
      'conta-a': ['error', { resultado: 'falhou', motivo: 'Firestore/14' }],
      'conta-b': ['error', { resultado: 'falhou', motivo: 'Firestore/4' }],
      'conta-c': ['info', { resultado: 'lida', criados: 1 }],
    });
    // The inactive conta asked for nothing and has no line.
    expect(r.linhas).toHaveLength(3);
    expect(rede.chamadas.filter((c) => c.metodo === 'POST')).toHaveLength(1);
  });

  it('★ a report that never finishes does not use up the next conta’s time', async () => {
    semear('conta-a');
    semear('conta-b');
    db.seed(caminhoPedido(PEDIDO_1, 'conta-b'), { numero: 1 });
    let pedidos = 0;
    const rede = espiaoDeFetch((c: ChamadaFetch) => {
      const url = new URL(c.url);
      if (url.hostname.endsWith('.amazonaws.com')) return new Response(TEXTO, { status: 200 });
      if (c.metodo === 'POST') {
        pedidos += 1;
        // The first conta to ask gets the report that never finishes.
        return respostaJson(202, { reportId: pedidos === 1 ? '900001' : '900002' });
      }
      if (url.pathname.includes('/documents/')) return respostaJson(200, { url: URL_RELATORIO });
      return url.pathname.endsWith('/900001')
        ? respostaJson(200, { processingStatus: 'IN_PROGRESS' })
        : respostaJson(200, { processingStatus: 'DONE', reportDocumentId: 'doc-1' });
    });
    const { linhas } = await rodar(rede);
    const resultados = Object.fromEntries(linhas.map((l) => [l.meta?.conta, l.meta]));
    expect(resultados).toMatchObject({
      'conta-a': { resultado: 'nao-lida', motivo: 'relatorio-nao-concluido' },
      'conta-b': { resultado: 'lida', criados: 1 },
    });
  });

  it('★ a refused request is that conta’s WARNING, not a crash', async () => {
    semear();
    const { linhas } = await rodar(
      amazon([respostaJson(403, { errors: [{ code: 'Unauthorized', message: 'x' }] })]),
    );
    expect(linhas[0]).toMatchObject({ nivel: 'warn', meta: { resultado: 'nao-lida' } });
  });
});
