/**
 * Orchestrator tests for the CC-e service, its 136 re-check and the sweep's
 * takeover (#81, #1676). vi.mock the library's two SEFAZ round-trips — the CC-e
 * send (`cartaCorrecaoNFe`) and the consSit read-back
 * (`consultarSituacaoNFeComXml` + `extrairEventosNFe`) — and back the Admin
 * SDK with the shared optimistic-concurrency double (`test/helpers/
 * occFirestore.ts`), so every reservation and outcome write runs its REAL
 * transaction: a held commit must abort and re-decide on the fresh snapshot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@delfrance/integrations-nfe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@delfrance/integrations-nfe')>();
  return {
    ...actual,
    cartaCorrecaoNFe: vi.fn(),
    consultarSituacaoNFeComXml: vi.fn(),
    extrairEventosNFe: vi.fn(),
  };
});
vi.mock('@delfrance/integrations-nfe/danfe', () => ({
  renderCartaCorrecao: vi.fn(async () => Buffer.from('%PDF')),
}));

import {
  cartaCorrecaoNFe,
  consultarSituacaoNFeComXml,
  extrairEventosNFe,
  MAX_RECONCILE_ATTEMPTS,
  NFeTransportError,
  NFeXsdValidationError,
  TP_EVENTO_CCE,
  type EventoRegistradoNFe,
} from '@delfrance/integrations-nfe';
import { renderCartaCorrecao } from '@delfrance/integrations-nfe/danfe';
import { deferred } from '@delfrance/data/testing';
import { ESTADO_ENVI_NFE_MSG, ESTADO_NFE, type CartaCorrecao } from '@delfrance/schemas';

import {
  CCE_RESERVA_ORFA_MS,
  cartaCorrecaoArtifactService,
  cartaCorrecaoService,
  MAX_ENVIOS_CCE,
  NFeCartaCorrecaoError,
  NFeCceEmAndamentoError,
  NFeCceSequenciaOcupadaError,
  NFeOrchestratorError,
  NFePedidoNotFoundError,
  reconcileCartaCorrecaoVinculo,
  retomarCartaCorrecaoOrfa,
} from '../../../lib/nfe/orchestrator';
import type { NFeBaseRuntime, NFeRuntime } from '../../../lib/nfe/runtime';
import type {
  CceVinculoTaskInput,
  CceVinculoTaskPayload,
  TaskScheduler,
} from '../../../lib/nfe/tasks';
import { FirestoreOcc } from '../../helpers/occFirestore';

const { aguardandoEnvio, aguardandoVinculo, concluido, error } = ESTADO_ENVI_NFE_MSG;
const CHAVE = '35260514200166000187550010000000071000000018';
const NFE_NS = 'http://www.portalfiscal.inf.br/nfe';
const XCORRECAO = 'Correcao do peso bruto informado no campo de transporte da nota';
const OUTRO = 'Correcao do endereco de entrega informado nas observacoes da nota';
const NFE = 'pedidos/PED-1/nfev4/s1';
const COL = `${NFE}/cartacorrecao`;

function fakeRuntime(): NFeRuntime & NFeBaseRuntime {
  const rt: NFeRuntime = {
    cert: {
      privateKeyPem: '',
      certificatePem: '',
      certificateDerBase64: '',
      subjectCommonName: 'TEST:99999999000191',
      cnpj: '99999999000191',
      notAfter: new Date(Date.now() + 86_400_000),
      pfxBuffer: Buffer.from(''),
      password: '',
    },
    agent: {} as never,
    ambiente: 'homologacao',
    uf: 'SP',
    tpAmb: '2',
    endpoints: {
      NfeAutorizacao: 'https://example/sefaz/aut',
      NfeRetAutorizacao: 'https://example/sefaz/ret',
      NfeConsultaProtocolo: 'https://example/sefaz/cons',
      NfeStatusServico: 'https://example/sefaz/sta',
      NfeInutilizacao: 'https://example/sefaz/inu',
      RecepcaoEvento: 'https://example/sefaz/rec',
    },
    svc: (authorizer) => ({
      endpoints: {
        NfeAutorizacao: `https://example/${authorizer}/aut`,
        NfeRetAutorizacao: `https://example/${authorizer}/ret`,
        NfeConsultaProtocolo: `https://example/${authorizer}/cons`,
        NfeStatusServico: `https://example/${authorizer}/sta`,
        RecepcaoEvento: `https://example/${authorizer}/rec`,
      },
      agent: {} as never,
    }),
    an: () => ({
      endpoints: { RecepcaoEvento: 'https://example/an/rec' },
      agent: {} as never,
    }),
    diagnostics: {
      subjectCommonName: 'TEST',
      notAfter: new Date(Date.now() + 86_400_000).toISOString(),
      chainSource: '/tmp/fake.pem',
    },
  };
  // Base runtime for the entry points; the fallback path (no stored cert)
  // resolves to this same fake via `envRuntime`.
  return { ...rt, envRuntime: () => rt };
}

/** An aprovada nfev4 doc (the correctable state). */
function aprovadaNfev4(): Record<string, unknown> {
  return {
    estado: ESTADO_NFE.aprovada,
    chave: CHAVE,
    numeracao: 1,
    serie: 1,
    cStat: '100',
    xMotivo: 'Autorizado o uso da NF-e',
    tpEmis: 1,
    // Denormalized on every emitted doc; the service reads it to resolve the
    // filial's signing cert.
    filialId: 'F-1',
    xml_nfe_proc: '<nfeProc/>',
    ultima_modificacao: Date.UTC(2026, 4, 29, 10),
  };
}

/** A `cartacorrecao` record as stored. */
function registro(campos: Partial<CartaCorrecao> = {}): Record<string, unknown> {
  return {
    xCorrecao: XCORRECAO,
    nSeqEvento: 1,
    xml_enviado: '<evento/>',
    xml_retorno: '<retEnvEvento/>',
    cStat: '135',
    xMotivo: 'Evento registrado e vinculado a NF-e',
    nProt: '135200000011111',
    error: null,
    tpEmis: 1,
    proximaConsultaEm: null,
    retries: null,
    envios: null,
    nSeqEventoSefazMax: null,
    xml_proc_evento: null,
    estado: concluido,
    timestamp: Date.UTC(2026, 4, 29, 10),
    ultima_modificacao: Date.UTC(2026, 4, 29, 10),
    ...campos,
  };
}

/** The library's CartaCorrecaoResult for a given per-evento cStat + nSeqEvento. */
function cceResult(cStat: string, nSeq: number) {
  return {
    ret: {
      idLote: '1',
      tpAmb: '2' as const,
      verAplic: 'SP_EVENTOS',
      cOrgao: '35' as const,
      cStat: '128',
      xMotivo: 'Lote de Evento Processado',
      versao: '1.00',
      retEvento: [
        {
          versao: '1.00',
          infEvento: {
            tpAmb: '2' as const,
            verAplic: 'SP_EVENTOS',
            cOrgao: '35' as const,
            cStat,
            xMotivo:
              cStat === '135'
                ? 'Evento registrado e vinculado a NF-e'
                : cStat === '573'
                  ? 'Rejeicao: Duplicidade de Evento'
                  : 'Rejeicao: Evento registrado mas nao vinculado a NF-e',
            chNFe: CHAVE,
            tpEvento: '110110',
            nSeqEvento: String(nSeq),
            dhRegEvento: '2026-05-29T10:30:00-03:00',
            ...(cStat === '573' ? {} : { nProt: '135200000077777' }),
          },
        },
      ],
    },
    signedEventoXml: `<evento xmlns="${NFE_NS}" versao="1.00"><infEvento Id="ID110110${CHAVE}${String(nSeq).padStart(2, '0')}">…</infEvento><Signature>…</Signature></evento>`,
    procEventoNFe: '<procEventoNFe>…</procEventoNFe>',
    rawResponse: `<retEnvEvento><cStat>${cStat}</cStat></retEnvEvento>`,
  };
}

/** One CC-e event a consSit shows. */
function evento(nSeqEvento: number, xCorrecao: string): EventoRegistradoNFe {
  return {
    tpEvento: TP_EVENTO_CCE,
    nSeqEvento,
    cStat: '135',
    xMotivo: 'Evento registrado e vinculado a NF-e',
    nProt: `13526000000000${String(nSeqEvento)}`,
    dhRegEvento: '2026-05-29T10:30:00-03:00',
    xCorrecao,
    procEventoXml: `<?xml version="1.0" encoding="UTF-8"?><procEventoNFe seq="${String(nSeqEvento)}"/>`,
  };
}

/** The consSit read-back answers with these CC-e events. */
function consSitMostra(...eventos: EventoRegistradoNFe[]): void {
  vi.mocked(consultarSituacaoNFeComXml).mockResolvedValue({
    ret: {} as never,
    retConsSitXml: '<retConsSitNFe/>',
  });
  vi.mocked(extrairEventosNFe).mockReturnValue(eventos);
}

/** Records the cStat-136 re-check tasks the service would enqueue (#81). */
function recordingScheduler(): { scheduler: TaskScheduler; cce: CceVinculoTaskInput[] } {
  const cce: CceVinculoTaskInput[] = [];
  return {
    scheduler: {
      async enqueueConsulta() {
        /* CC-e never enqueues a lote consult */
      },
      async enqueueCceVinculo(input) {
        cce.push(input);
      },
    },
    cce,
  };
}

function novoDb(registros: Record<string, Record<string, unknown>> = {}): FirestoreOcc {
  const db = new FirestoreOcc();
  db.semear(NFE, aprovadaNfev4());
  for (const [id, dados] of Object.entries(registros)) db.semear(`${COL}/${id}`, dados);
  return db;
}

function servico(db: FirestoreOcc, texto = XCORRECAO, scheduler?: TaskScheduler) {
  return cartaCorrecaoService(db.comoFirestore(), fakeRuntime(), 'PED-1', 's1', texto, scheduler);
}

const sends = () => vi.mocked(cartaCorrecaoNFe).mock.calls;

beforeEach(() => {
  // Fixtures have no per-filial stored cert — emit the CC-e with the env cert
  // via the fallback (per-filial resolution covered in filial-cert.test.ts).
  process.env.NFE_CERT_ENV_FALLBACK = '1';
  vi.mocked(cartaCorrecaoNFe).mockReset();
  vi.mocked(consultarSituacaoNFeComXml).mockReset();
  vi.mocked(extrairEventosNFe).mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.NFE_CERT_ENV_FALLBACK;
});

describe('cartaCorrecaoService — the reservation (#1676)', () => {
  it('reserves cce-01-0 as aguardandoEnvio BEFORE the send; 135 makes it concluido (reused:false)', async () => {
    const db = novoDb();
    let noEnvio: Record<string, unknown> | undefined;
    vi.mocked(cartaCorrecaoNFe).mockImplementation(async () => {
      noEnvio = db.dados(`${COL}/cce-01-0`);
      return cceResult('135', 1) as never;
    });

    const result = await servico(db);

    expect(noEnvio).toMatchObject({ estado: aguardandoEnvio, nSeqEvento: 1, envios: 1 });
    expect(result).toMatchObject({
      accepted: true,
      pending: false,
      reused: false,
      cStat: '135',
      nSeqEvento: 1,
      nProt: '135200000077777',
      cceId: 'cce-01-0',
    });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: concluido,
      nSeqEvento: 1,
      nProt: '135200000077777',
      xCorrecao: XCORRECAO,
      envios: 1,
      xml_enviado: expect.stringContaining('ID110110'),
    });
  });

  it('the same text after it is registered → NO SEFAZ call, reused:true with the stored nSeq and nProt', async () => {
    const db = novoDb({ 'cce-01-0': registro({ nSeqEvento: 1, envios: 1 }) });

    const result = await servico(db);

    expect(sends()).toHaveLength(0);
    expect(result).toMatchObject({
      accepted: true,
      reused: true,
      nSeqEvento: 1,
      nProt: '135200000011111',
      cceId: 'cce-01-0',
    });
  });

  it('NEAR-MISS: the same text as an IMPORTED legacy carta is sent again — a skipped legacy carta may sit above it', async () => {
    const db = novoDb({ Xa1legacy: registro({ nSeqEvento: 1, envios: null }) });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('135', 2) as never);

    const result = await servico(db);

    expect(sends()[0]![1].nSeqEvento).toBe(2);
    expect(result).toMatchObject({ reused: false, cceId: 'cce-02-0' });
  });

  it('EQUAL pair: the same correction with accents is the same wire text — reused', async () => {
    const db = novoDb({
      'cce-01-0': registro({ xCorrecao: 'Correcao do endereco de entrega', envios: 1 }),
    });
    const result = await servico(db, 'Correção do endereço de entrega');
    expect(sends()).toHaveLength(0);
    expect(result.reused).toBe(true);
  });

  it('NEAR-MISS: the same words in another case are another carta — sent at the next sequence', async () => {
    const db = novoDb({
      'cce-01-0': registro({ xCorrecao: 'Correcao do endereco de entrega', envios: 1 }),
    });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('135', 2) as never);
    const result = await servico(db, 'CORRECAO DO ENDERECO DE ENTREGA');
    expect(sends()).toHaveLength(1);
    expect(result).toMatchObject({ reused: false, nSeqEvento: 2, cceId: 'cce-02-0' });
  });

  it('a different text after concluido reserves the next sequence', async () => {
    const db = novoDb({ legado: registro({ nSeqEvento: 1, xCorrecao: OUTRO }) });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('135', 2) as never);

    const result = await servico(db);

    expect(sends()[0]![1].nSeqEvento).toBe(2);
    expect(result).toMatchObject({ nSeqEvento: 2, cceId: 'cce-02-0', reused: false });
  });

  it('over the #1681 import: legacy concluido at 1 and 3 (2 unreadable, so absent) → sends 4, never the held 3', async () => {
    const db = novoDb({
      Xa1legacy: registro({ nSeqEvento: 1, xCorrecao: OUTRO }),
      Zq9legacy: registro({ nSeqEvento: 3, xCorrecao: OUTRO, cStat: '136' }),
    });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('135', 4) as never);

    const result = await servico(db);

    expect(sends()[0]![1].nSeqEvento).toBe(4);
    expect(result).toMatchObject({ nSeqEvento: 4, cceId: 'cce-04-0' });
  });

  it('over the #1681 import: a legacy "incerta" error (no verdict) at 2 holds its number; a legacy rejection at 3 does not', async () => {
    const db = novoDb({
      a: registro({ nSeqEvento: 1, xCorrecao: OUTRO }),
      b: registro({ nSeqEvento: 2, estado: error, cStat: null, nProt: null, xml_retorno: null }),
      c: registro({ nSeqEvento: 3, estado: error, cStat: '240', nProt: null }),
    });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('135', 3) as never);

    await servico(db);

    expect(sends()[0]![1].nSeqEvento).toBe(3);
  });

  it('cStat 136 → aguardandoVinculo + a re-check enqueued, pending (#81)', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('136', 1) as never);
    const { scheduler, cce } = recordingScheduler();

    const result = await servico(db, XCORRECAO, scheduler);

    expect(result).toMatchObject({ accepted: false, pending: true, cStat: '136', nSeqEvento: 1 });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: aguardandoVinculo,
      retries: 0,
      error: null,
      proximaConsultaEm: expect.any(Number),
    });
    expect(cce).toEqual([
      expect.objectContaining({ cceId: 'cce-01-0', nSeqEvento: 1, attempt: 0 }),
    ]);
  });

  it('a 136 whose write lost (the record is already concluido) enqueues NO re-check and reports the live carta', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockImplementation(async () => {
      // A concurrent run registered this reservation while ours was in flight.
      const vivo = db.dados(`${COL}/cce-01-0`)!;
      db.semear(`${COL}/cce-01-0`, {
        ...vivo,
        estado: concluido,
        cStat: '135',
        nProt: '135200000099999',
      });
      return cceResult('136', 1) as never;
    });
    const { scheduler, cce } = recordingScheduler();

    const result = await servico(db, XCORRECAO, scheduler);

    expect(cce).toHaveLength(0);
    expect(result).toMatchObject({ accepted: true, reused: true, nProt: '135200000099999' });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: concluido, cStat: '135' });
  });

  it('a SEFAZ rejection → error + 422; the number is free again, so the retry reuses it as cce-01-1', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('240', 1) as never);

    await expect(servico(db)).rejects.toMatchObject({
      name: 'NFeCartaCorrecaoError',
      cStat: '240',
    });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: error, cStat: '240' });

    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('135', 1) as never);
    const result = await servico(db);
    expect(result).toMatchObject({ nSeqEvento: 1, cceId: 'cce-01-1' });
    // The rejected attempt's audit is never overwritten.
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: error, cStat: '240' });
  });

  it('N > 20 is refused before any send', async () => {
    const db = novoDb({ a: registro({ nSeqEvento: 20, xCorrecao: OUTRO }) });
    await expect(servico(db)).rejects.toThrow(/acima do limite de 20/);
    expect(sends()).toHaveLength(0);
    expect(db.filhos(COL)).toHaveLength(1);
  });

  it('a transport failure leaves the reservation in flight (envios 1, no error record) and propagates', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockRejectedValue(new NFeTransportError('socket hang up'));

    await expect(servico(db)).rejects.toBeInstanceOf(NFeTransportError);
    expect(db.filhos(COL)).toHaveLength(1);
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: aguardandoEnvio,
      envios: 1,
      cStat: null,
      error: null,
    });
  });

  it('while that reservation is fresh, a resubmit sends NOTHING — 409 for the same text and for another', async () => {
    const db = novoDb({
      'cce-01-0': registro({
        estado: aguardandoEnvio,
        envios: 1,
        cStat: null,
        nProt: null,
        ultima_modificacao: Date.now() - 60_000,
      }),
    });

    await expect(servico(db)).rejects.toBeInstanceOf(NFeCceEmAndamentoError);
    const outra = servico(db, OUTRO);
    await expect(outra).rejects.toMatchObject({
      name: 'NFeCceEmAndamentoError',
      nSeqEvento: 1,
      message: expect.stringMatching(/substitui a anterior/),
    });
    expect(sends()).toHaveLength(0);
  });

  it('an ORPHAN blocks another text too, and the 409 says how to finish it (resubmit its own text)', async () => {
    const db = novoDb({
      'cce-01-0': registro({
        estado: aguardandoEnvio,
        envios: 1,
        cStat: null,
        nProt: null,
        ultima_modificacao: Date.now() - 11 * 60_000,
      }),
    });
    await expect(servico(db, OUTRO)).rejects.toMatchObject({
      name: 'NFeCceEmAndamentoError',
      message: expect.stringMatching(/sem confirmação da SEFAZ: reenvie o texto dela/),
    });
    expect(sends()).toHaveLength(0);
  });

  it('once orphaned (11 min, ms stamp), a same-text resubmit takes it over at the SAME sequence (envios 2)', async () => {
    const db = novoDb({
      'cce-01-0': registro({
        estado: aguardandoEnvio,
        envios: 1,
        cStat: null,
        nProt: null,
        ultima_modificacao: Date.now() - 11 * 60_000,
      }),
    });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('135', 1) as never);

    const result = await servico(db);

    expect(sends()[0]![1].nSeqEvento).toBe(1);
    expect(result).toMatchObject({ cceId: 'cce-01-0', accepted: true });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: concluido, envios: 2 });
    expect(db.filhos(COL)).toHaveLength(1);
  });

  it('a takeover’s re-send refused (656) says nothing about the first send: closed, number HELD, the next carta takes N + 1', async () => {
    const db = novoDb({
      'cce-01-0': registro({
        estado: aguardandoEnvio,
        envios: 1,
        cStat: null,
        nProt: null,
        ultima_modificacao: Date.now() - 11 * 60_000,
      }),
    });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('656', 1) as never);

    await expect(servico(db)).rejects.toMatchObject({
      name: 'NFeCartaCorrecaoError',
      cStat: '656',
    });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: error,
      cStat: '656',
      envios: 2,
      error: expect.stringMatching(/reenvio: o envio anterior pode ter sido registrado/),
    });

    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('135', 2) as never);
    const result = await servico(db, OUTRO);
    expect(sends()[1]![1].nSeqEvento).toBe(2);
    expect(result.nSeqEvento).toBe(2);
  });

  it('NEAR-MISS: the same refusal on a FIRST send frees the number — the retry reuses it', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('656', 1) as never);
    await expect(servico(db)).rejects.toMatchObject({ cStat: '656' });
    expect(db.dados(`${COL}/cce-01-0`)?.error).not.toMatch(/reenvio/);

    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('135', 1) as never);
    expect((await servico(db)).nSeqEvento).toBe(1);
  });

  it('an XSD failure of OUR request (before the send) closes the reservation and rethrows; its number stays held', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockRejectedValueOnce(
      new NFeXsdValidationError('detEventoCCe', [{ message: 'xCorrecao too short', line: 1 }]),
    );

    await expect(servico(db)).rejects.toBeInstanceOf(NFeXsdValidationError);
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: error,
      cStat: null,
      error: expect.stringMatching(/não enviada à SEFAZ \(NFeXsdValidationError/),
    });

    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('135', 2) as never);
    const result = await servico(db);
    expect(result).toMatchObject({ nSeqEvento: 2, cceId: 'cce-02-0' });
  });

  it('NEAR-MISS: an XSD failure of SEFAZ’s REPLY may follow a registration — the reservation stays in flight', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockRejectedValue(
      new NFeXsdValidationError('retEnvEvento', [{ message: 'bad reply', line: 1 }]),
    );
    await expect(servico(db)).rejects.toBeInstanceOf(NFeXsdValidationError);
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: aguardandoEnvio, error: null });
  });

  it('a certificate failure reserves NOTHING', async () => {
    delete process.env.NFE_CERT_ENV_FALLBACK;
    const db = novoDb();
    await expect(servico(db)).rejects.toThrow();
    expect(db.filhos(COL)).toHaveLength(0);
    expect(sends()).toHaveLength(0);
  });

  /**
   * Two same-text requests: `a`'s reservation is held at its commit until `b`'s
   * has committed; `b`'s send waits on `libera`. Returns both outcomes.
   */
  async function corrida(
    db: FirestoreOcc,
    liberarAntesDoPerdedor: boolean,
  ): Promise<{ a: PromiseSettledResult<unknown>; b: PromiseSettledResult<unknown> }> {
    const libera = deferred();
    vi.mocked(cartaCorrecaoNFe).mockImplementation(async () => {
      await libera.promise;
      return cceResult('135', 1) as never;
    });
    const parado = deferred();
    const soltaPerdedor = deferred();
    let primeira = true;
    db.occ.beforeCommit = async () => {
      if (!primeira) return;
      primeira = false;
      parado.resolve();
      await soltaPerdedor.promise;
    };

    const a = servico(db);
    await parado.promise;
    const b = servico(db);
    // `b`'s reservation is committed once its record exists.
    await vi.waitFor(() => expect(db.dados(`${COL}/cce-01-0`)).toBeDefined());
    if (liberarAntesDoPerdedor) {
      libera.resolve();
      await vi.waitFor(() => expect(db.dados(`${COL}/cce-01-0`)?.estado).toBe(concluido));
    }
    soltaPerdedor.resolve();
    const ra = await Promise.allSettled([a]);
    libera.resolve();
    const rb = await Promise.allSettled([b]);
    return { a: ra[0]!, b: rb[0]! };
  }

  it('two same-text requests together send exactly ONE event; the loser, re-running mid-send, gets 409', async () => {
    const db = novoDb();
    const { a, b } = await corrida(db, false);

    expect(b).toMatchObject({ status: 'fulfilled', value: { accepted: true, reused: false } });
    expect(a.status).toBe('rejected');
    expect((a as PromiseRejectedResult).reason).toBeInstanceOf(NFeCceEmAndamentoError);
    expect(sends()).toHaveLength(1);
    expect(db.filhos(COL)).toHaveLength(1);
    // The held reservation lost the version check and re-decided.
    expect(db.occ.txLog.some((e) => e.phase === 'abort')).toBe(true);
  });

  it('…and once the winner registered, the loser re-runs to reused:true — still ONE event', async () => {
    const db = novoDb();
    const { a, b } = await corrida(db, true);

    expect(b).toMatchObject({ status: 'fulfilled', value: { reused: false } });
    expect(a).toMatchObject({ status: 'fulfilled', value: { reused: true, cceId: 'cce-01-0' } });
    expect(sends()).toHaveLength(1);
  });

  it('a run whose reservation was taken over meanwhile: its rejection is dropped and it reports the live record', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockImplementationOnce(async () => {
      // A takeover lands while this send is in flight (envios 1 → 2).
      const vivo = db.dados(`${COL}/cce-01-0`)!;
      db.semear(`${COL}/cce-01-0`, { ...vivo, envios: 2, ultima_modificacao: Date.now() });
      return cceResult('240', 1) as never;
    });

    await expect(servico(db)).rejects.toBeInstanceOf(NFeCceEmAndamentoError);
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: aguardandoEnvio,
      envios: 2,
      cStat: null,
    });
  });

  it('…but its REGISTRATION lands over the takeover: SEFAZ’s 135 is a fact about the number', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockImplementationOnce(async () => {
      const vivo = db.dados(`${COL}/cce-01-0`)!;
      db.semear(`${COL}/cce-01-0`, { ...vivo, envios: 2, ultima_modificacao: Date.now() });
      return cceResult('135', 1) as never;
    });

    const result = await servico(db);
    expect(result).toMatchObject({ accepted: true, reused: false });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: concluido, envios: 2 });
  });
});

describe('cartaCorrecaoService — a 573 is resolved against SEFAZ, never assumed (#1676)', () => {
  function orfa(campos: Partial<CartaCorrecao> = {}): Record<string, unknown> {
    return registro({
      estado: aguardandoEnvio,
      envios: 1,
      cStat: null,
      xMotivo: null,
      nProt: null,
      xml_retorno: null,
      ultima_modificacao: Date.now() - 11 * 60_000,
      ...campos,
    });
  }

  it('takeover → 573 → the consSit shows THIS text at N → concluido with SEFAZ’s nProt and procEventoNFe, reused', async () => {
    const db = novoDb({ 'cce-01-0': orfa() });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('573', 1) as never);
    consSitMostra(evento(1, XCORRECAO));

    const result = await servico(db);

    expect(vi.mocked(consultarSituacaoNFeComXml)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/sefaz/cons' }),
      { chave: CHAVE },
    );
    expect(vi.mocked(extrairEventosNFe)).toHaveBeenCalledWith('<retConsSitNFe/>', TP_EVENTO_CCE);
    expect(result).toMatchObject({
      accepted: true,
      reused: true,
      cStat: '135',
      nProt: '135260000000001',
      nSeqEvento: 1,
    });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: concluido,
      nProt: '135260000000001',
      xml_proc_evento: expect.stringContaining('<procEventoNFe seq="1"/>'),
      nSeqEventoSefazMax: 1,
      // The reply that produced the outcome is kept as the audit.
      xml_retorno: expect.stringContaining('573'),
    });
  });

  it('first send → 573 → the consSit shows ANOTHER text at N, max 3 → error + 422 naming 3; the next call reserves 4', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('573', 1) as never);
    consSitMostra(evento(1, OUTRO), evento(3, OUTRO));

    const falha = await servico(db).catch((e: unknown) => e);

    expect(falha).toBeInstanceOf(NFeCceSequenciaOcupadaError);
    expect(falha).toMatchObject({ cStat: '573', nSeqEvento: 1, nSeqEventoSefazMax: 3 });
    expect((falha as Error).message).toMatch(/outro texto.*a próxima usará a sequência 4/s);
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: error,
      cStat: '573',
      nSeqEventoSefazMax: 3,
    });

    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('135', 4) as never);
    const result = await servico(db);
    expect(result).toMatchObject({ nSeqEvento: 4, cceId: 'cce-04-0' });
  });

  it('first send → 573 → the consSit FAILS → closed as occupied (N held), never left in flight', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('573', 1) as never);
    vi.mocked(consultarSituacaoNFeComXml).mockRejectedValue(new NFeTransportError('timeout'));

    await expect(servico(db)).rejects.toMatchObject({
      name: 'NFeCceSequenciaOcupadaError',
      nSeqEventoSefazMax: 1,
      message: expect.stringMatching(/não foi possível ler qual carta é/),
    });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: error, cStat: '573' });
  });

  it('first send → 573 → a consSit that does not list N → same: closed as occupied', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('573', 1) as never);
    consSitMostra();
    await expect(servico(db)).rejects.toBeInstanceOf(NFeCceSequenciaOcupadaError);
  });

  it('takeover → 573 → the consSit FAILS → stays in flight with the 573 recorded (409); the next takeover re-reads WITHOUT resending', async () => {
    const db = novoDb({ 'cce-01-0': orfa() });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('573', 1) as never);
    vi.mocked(consultarSituacaoNFeComXml).mockRejectedValueOnce(new NFeTransportError('timeout'));

    await expect(servico(db)).rejects.toMatchObject({
      name: 'NFeCceEmAndamentoError',
      message: expect.stringMatching(/em verificação/),
    });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({
      estado: aguardandoEnvio,
      cStat: '573',
      envios: 2,
    });
    expect(sends()).toHaveLength(1);

    // Grace over again: the next takeover only consults.
    const vivo = db.dados(`${COL}/cce-01-0`)!;
    db.semear(`${COL}/cce-01-0`, { ...vivo, ultima_modificacao: Date.now() - 11 * 60_000 });
    consSitMostra(evento(1, XCORRECAO));
    const result = await servico(db);

    expect(sends()).toHaveLength(1);
    expect(result).toMatchObject({ accepted: true, reused: true });
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: concluido, envios: 3 });
  });

  it('a 573 event of OUR text that is not registered at SEFAZ (cStat ≠ 135/136) is not proof', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('573', 1) as never);
    consSitMostra({ ...evento(1, XCORRECAO), cStat: '573' });
    await expect(servico(db)).rejects.toBeInstanceOf(NFeCceSequenciaOcupadaError);
  });

  it('rule 6: a consSit failure of an UNKNOWN class is a bug — it propagates', async () => {
    const db = novoDb();
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('573', 1) as never);
    vi.mocked(consultarSituacaoNFeComXml).mockRejectedValue(new TypeError('boom'));
    await expect(servico(db)).rejects.toBeInstanceOf(TypeError);
  });
});

describe('cartaCorrecaoService — preconditions', () => {
  it('estado not aprovada (rejeitada) → throws NFeCartaCorrecaoError, nothing reserved or sent', async () => {
    const db = novoDb();
    db.semear(NFE, { ...aprovadaNfev4(), estado: ESTADO_NFE.rejeitada });
    await expect(servico(db)).rejects.toBeInstanceOf(NFeCartaCorrecaoError);
    expect(sends()).toHaveLength(0);
    expect(db.filhos(COL)).toHaveLength(0);
  });

  it("EPEC-approved (estado 'p') → rejected with the transmit-first message, no event sent (#86)", async () => {
    const db = novoDb();
    db.semear(NFE, { ...aprovadaNfev4(), tpEmis: 4, estado: ESTADO_NFE.epecAprovado });
    await expect(servico(db)).rejects.toThrow(/transmita a NF-e completa/);
    expect(sends()).toHaveLength(0);
  });

  it('SVC contingency NF-e (tpEmis=6) → CC-e sent to the HOME SEFAZ RecepcaoEvento', async () => {
    // The SVC does not serve CC-e, but SVC-authorized documents are shared
    // with the normal environment, which registers the event (MOC 7.0 Anexo
    // III §2.1.3.4-d) — so the CC-e must go out, routed to the home SEFAZ.
    const db = novoDb();
    db.semear(NFE, { ...aprovadaNfev4(), tpEmis: 6 });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('135', 1) as never);

    const result = await servico(db);

    expect(result.accepted).toBe(true);
    expect(vi.mocked(cartaCorrecaoNFe)).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example/sefaz/rec' }),
      expect.anything(),
    );
    expect(db.dados(`${COL}/cce-01-0`)).toMatchObject({ estado: concluido, tpEmis: 6 });
  });

  it('throws NFePedidoNotFoundError (→ 404) when the nfev4 doc id does not exist', async () => {
    const db = new FirestoreOcc();
    await expect(servico(db)).rejects.toBeInstanceOf(NFePedidoNotFoundError);
    expect(sends()).toHaveLength(0);
  });

  it('throws NFeOrchestratorError when the nfev4 doc has no chave', async () => {
    const db = novoDb();
    db.semear(NFE, { ...aprovadaNfev4(), chave: null });
    await expect(servico(db)).rejects.toBeInstanceOf(NFeOrchestratorError);
    expect(sends()).toHaveLength(0);
  });
});

describe('reconcileCartaCorrecaoVinculo (#81 CC-e 136 re-check)', () => {
  const CCE = `${COL}/cce-1`;

  /** A persisted, still-pending (aguardandoVinculo) CC-e record. */
  function pendingCce(nSeq = 1): Record<string, unknown> {
    return registro({
      nSeqEvento: nSeq,
      cStat: '136',
      xMotivo: 'Evento registrado mas nao vinculado a NF-e',
      nProt: null,
      proximaConsultaEm: 1000,
      retries: 0,
      envios: 1,
      estado: aguardandoVinculo,
    });
  }

  function input(attempt = 0, nSeq = 1): CceVinculoTaskPayload {
    return {
      kind: 'cce-vinculo',
      pedidoId: 'PED-1',
      nfeId: 's1',
      cceId: 'cce-1',
      nSeqEvento: nSeq,
      attempt,
    };
  }

  function reconcile(db: FirestoreOcc, i = input()) {
    return reconcileCartaCorrecaoVinculo(db.comoFirestore(), fakeRuntime(), i);
  }

  it('135 → resolves the record to concluido (re-send uses the record’s own nSeqEvento)', async () => {
    const db = novoDb({ 'cce-1': pendingCce(2) });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('135', 2) as never);

    const res = await reconcile(db, input(0, 2));

    expect(res).toMatchObject({ disposition: 'resolved', stillPending: false });
    expect(sends()[0]![1].nSeqEvento).toBe(2);
    expect(db.dados(CCE)).toMatchObject({
      estado: concluido,
      proximaConsultaEm: null,
      retries: null,
    });
  });

  it('573 (the 136 registered it) → concluido, keeping the original nProt', async () => {
    const db = novoDb({ 'cce-1': { ...pendingCce(), nProt: '135200000055555' } });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('573', 1) as never);

    const res = await reconcile(db);

    expect(res.disposition).toBe('resolved');
    expect(db.dados(CCE)).toMatchObject({ estado: concluido, nProt: '135200000055555' });
    // The re-check never consults — its 573 is its own carta.
    expect(vi.mocked(consultarSituacaoNFeComXml)).not.toHaveBeenCalled();
  });

  it('still 136 under the cap → stays aguardandoVinculo, bumps retries + proximaConsultaEm', async () => {
    const db = novoDb({ 'cce-1': pendingCce() });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('136', 1) as never);

    const res = await reconcile(db, input(0));

    expect(res).toMatchObject({ disposition: 'pending', stillPending: true, nextAttempt: 1 });
    expect(db.dados(CCE)).toMatchObject({
      estado: aguardandoVinculo,
      retries: 1,
      proximaConsultaEm: expect.any(Number),
      xml_retorno: expect.stringContaining('136'),
    });
  });

  it('136 at the attempt cap → terminal error, no further re-check', async () => {
    const db = novoDb({ 'cce-1': { ...pendingCce(), retries: MAX_RECONCILE_ATTEMPTS - 1 } });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('136', 1) as never);

    const res = await reconcile(db, input(MAX_RECONCILE_ATTEMPTS - 1));

    expect(res).toMatchObject({ disposition: 'capped', stillPending: false });
    expect(db.dados(CCE)).toMatchObject({
      estado: error,
      proximaConsultaEm: null,
      retries: null,
      xml_retorno: expect.stringContaining('136'),
    });
  });

  it('the count is the RECORD’s, not the task’s: a stale delivery (attempt 0, record at 3) bumps to 4', async () => {
    const db = novoDb({ 'cce-1': { ...pendingCce(), retries: 3 } });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('136', 1) as never);

    const res = await reconcile(db, input(0));

    expect(res).toMatchObject({ disposition: 'pending', nextAttempt: 4 });
    expect(db.dados(CCE)).toMatchObject({ retries: 4 });
  });

  it('…so a stale delivery cannot stretch the cap: the record at cap − 1 closes whatever the task says', async () => {
    const db = novoDb({ 'cce-1': { ...pendingCce(), retries: MAX_RECONCILE_ATTEMPTS - 1 } });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('136', 1) as never);
    expect((await reconcile(db, input(0))).disposition).toBe('capped');
  });

  it('any other cStat → terminal error (rejected)', async () => {
    const db = novoDb({ 'cce-1': pendingCce() });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('240', 1) as never);
    expect((await reconcile(db)).disposition).toBe('rejected');
    expect(db.dados(CCE)).toMatchObject({ estado: error });
  });

  it('a re-send refused (656) after the 136 registered it: closed, but the number stays HELD — the next carta takes 2', async () => {
    const db = novoDb({ 'cce-1': { ...pendingCce(), nProt: '135200000055555' } });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('656', 1) as never);

    expect((await reconcile(db)).disposition).toBe('rejected');
    expect(db.dados(CCE)).toMatchObject({
      estado: error,
      cStat: '656',
      nProt: '135200000055555',
      error: expect.stringMatching(/a sequência 1 continua ocupada/),
    });

    vi.mocked(cartaCorrecaoNFe).mockResolvedValueOnce(cceResult('135', 2) as never);
    const result = await servico(db, OUTRO);
    expect(sends()[1]![1].nSeqEvento).toBe(2);
    expect(result.nSeqEvento).toBe(2);
  });

  it('record already terminal → idempotent no-op (no re-send, no write)', async () => {
    const db = novoDb({ 'cce-1': { ...pendingCce(), estado: concluido } });
    const antes = db.dados(CCE);
    const res = await reconcile(db);
    expect(res).toMatchObject({ disposition: 'already-resolved', stillPending: false });
    expect(sends()).toHaveLength(0);
    expect(db.dados(CCE)).toEqual(antes);
  });

  it('NF-e no longer aprovada (cancelada) → closes the record as error, no re-send', async () => {
    const db = novoDb({ 'cce-1': pendingCce() });
    db.semear(NFE, { ...aprovadaNfev4(), estado: ESTADO_NFE.cancelada });
    const res = await reconcile(db);
    expect(res.disposition).toBe('gone');
    expect(sends()).toHaveLength(0);
    expect(db.dados(CCE)).toMatchObject({ estado: error });
  });

  it('cce record gone → no-op gone, no re-send', async () => {
    const db = novoDb();
    expect((await reconcile(db)).disposition).toBe('gone');
    expect(sends()).toHaveLength(0);
  });

  it('a task and the sweep together: the second bump of the SAME round is dropped — no double count — yet the task keeps its cadence at the live count', async () => {
    const db = novoDb({ 'cce-1': pendingCce() });
    vi.mocked(cartaCorrecaoNFe).mockImplementation(async () => {
      // The other re-check bumped the record while this send was in flight.
      const vivo = db.dados(CCE)!;
      if (vivo.retries === 0) db.semear(CCE, { ...vivo, retries: 1 });
      return cceResult('136', 1) as never;
    });

    const res = await reconcile(db, input(0));

    expect(res).toMatchObject({ disposition: 'pending', stillPending: true, nextAttempt: 1 });
    expect(db.dados(CCE)).toMatchObject({ retries: 1 });
  });

  it('NEAR-MISS: a lost bump whose record was RESOLVED meanwhile stops — no re-enqueue', async () => {
    const db = novoDb({ 'cce-1': pendingCce() });
    vi.mocked(cartaCorrecaoNFe).mockImplementation(async () => {
      const vivo = db.dados(CCE)!;
      db.semear(CCE, { ...vivo, estado: concluido, cStat: '135' });
      return cceResult('136', 1) as never;
    });
    expect(await reconcile(db, input(0))).toMatchObject({
      disposition: 'already-resolved',
      stillPending: false,
    });
  });

  it('a capped error never lands over a concluido a concurrent re-check wrote', async () => {
    const db = novoDb({ 'cce-1': { ...pendingCce(), retries: MAX_RECONCILE_ATTEMPTS - 1 } });
    vi.mocked(cartaCorrecaoNFe).mockImplementation(async () => {
      const vivo = db.dados(CCE)!;
      db.semear(CCE, { ...vivo, estado: concluido, cStat: '135' });
      return cceResult('136', 1) as never;
    });

    const res = await reconcile(db, input(MAX_RECONCILE_ATTEMPTS - 1));

    expect(res.disposition).toBe('already-resolved');
    expect(db.dados(CCE)).toMatchObject({ estado: concluido, cStat: '135' });
  });
});

describe('retomarCartaCorrecaoOrfa — the sweep’s takeover (#1676)', () => {
  function orfa(campos: Partial<CartaCorrecao> = {}): Record<string, unknown> {
    return registro({
      estado: aguardandoEnvio,
      envios: 1,
      cStat: null,
      nProt: null,
      ultima_modificacao: Date.now() - 11 * 60_000,
      ...campos,
    });
  }
  const retomar = (db: FirestoreOcc) =>
    retomarCartaCorrecaoOrfa(db.comoFirestore(), fakeRuntime(), {
      pedidoId: 'PED-1',
      nfeId: 's1',
      cceId: 'cce-03-0',
    });

  it('an orphan is sent again at its OWN sequence; 135 → concluido, terminal', async () => {
    const db = novoDb({ 'cce-03-0': orfa({ nSeqEvento: 3 }) });
    vi.mocked(cartaCorrecaoNFe).mockResolvedValue(cceResult('135', 3) as never);

    expect(await retomar(db)).toEqual({ stillPending: false, estado: concluido });
    expect(sends()[0]![1].nSeqEvento).toBe(3);
    expect(db.dados(`${COL}/cce-03-0`)).toMatchObject({ estado: concluido, envios: 2 });
  });

  it('a fresh reservation (its request may be live) is left alone', async () => {
    const db = novoDb({
      'cce-03-0': orfa({
        nSeqEvento: 3,
        ultima_modificacao: Date.now() - CCE_RESERVA_ORFA_MS + 60_000,
      }),
    });
    expect(await retomar(db)).toEqual({ stillPending: true, estado: aguardandoEnvio });
    expect(sends()).toHaveLength(0);
  });

  it(`at ${String(MAX_ENVIOS_CCE)} sends → closed as error, nothing sent`, async () => {
    const db = novoDb({ 'cce-03-0': orfa({ nSeqEvento: 3, envios: MAX_ENVIOS_CCE }) });
    expect(await retomar(db)).toEqual({ stillPending: false, estado: error });
    expect(sends()).toHaveLength(0);
  });

  it('the NF-e was cancelled meanwhile → closed as error, nothing sent', async () => {
    const db = novoDb({ 'cce-03-0': orfa({ nSeqEvento: 3 }) });
    db.semear(NFE, { ...aprovadaNfev4(), estado: ESTADO_NFE.cancelada });
    expect(await retomar(db)).toEqual({ stillPending: false, estado: error });
    expect(sends()).toHaveLength(0);
  });

  it('a transport failure on the takeover propagates and leaves it in flight (envios 2)', async () => {
    const db = novoDb({ 'cce-03-0': orfa({ nSeqEvento: 3 }) });
    vi.mocked(cartaCorrecaoNFe).mockRejectedValue(new NFeTransportError('down'));
    await expect(retomar(db)).rejects.toBeInstanceOf(NFeTransportError);
    expect(db.dados(`${COL}/cce-03-0`)).toMatchObject({ estado: aguardandoEnvio, envios: 2 });
  });
});

describe('cartaCorrecaoArtifactService — the proof of registration', () => {
  it('prefers the consSit procEventoNFe over a 573 xml_retorno', async () => {
    const db = novoDb({
      'cce-01-0': registro({
        xml_retorno: '<retEnvEvento>573</retEnvEvento>',
        xml_proc_evento: '<procEventoNFe/>',
      }),
    });
    await cartaCorrecaoArtifactService(db.comoFirestore(), 'PED-1', 's1', 'cce-01-0');
    expect(vi.mocked(renderCartaCorrecao)).toHaveBeenLastCalledWith(
      expect.objectContaining({ xmlRetorno: '<procEventoNFe/>' }),
      expect.anything(),
    );
  });

  it('falls back to the send’s retEnvEvento; refuses a carta that is not concluido', async () => {
    const db = novoDb({
      'cce-01-0': registro({ xml_retorno: '<retEnvEvento>135</retEnvEvento>' }),
      'cce-02-0': registro({ estado: aguardandoEnvio }),
    });
    await cartaCorrecaoArtifactService(db.comoFirestore(), 'PED-1', 's1', 'cce-01-0');
    expect(vi.mocked(renderCartaCorrecao)).toHaveBeenLastCalledWith(
      expect.objectContaining({ xmlRetorno: '<retEnvEvento>135</retEnvEvento>' }),
      expect.anything(),
    );
    await expect(
      cartaCorrecaoArtifactService(db.comoFirestore(), 'PED-1', 's1', 'cce-02-0'),
    ).rejects.toThrow(/não registrada/);
  });
});
