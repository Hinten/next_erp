import type { Firestore } from 'firebase-admin/firestore';
import {
  MercadoLivreHttpError,
  MercadoLivreReauthRequiredError,
  mlClaimReturnSchema,
  mlClaimSchema,
  type MercadoLivreApi,
} from '@delfrance/integrations-mercado-livre';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  novos: vi.fn(),
  registrar: vi.fn(),
  resolverPedido: vi.fn(),
}));
vi.mock('./claimDevolucao', async (original) => ({
  ...(await original<typeof import('./claimDevolucao')>()),
  codigosDevolucaoNovos: h.novos,
  registrarCodigosDevolucao: h.registrar,
}));
vi.mock('../pedidos/orderPedidoResolve', () => ({ resolvePedidoIdByOrderId: h.resolverPedido }));

import { makeIncidenteIdClaim } from './claimIds';
import { processarContaCodigos } from './codigosDevolucaoRetroativo';

const ORDER = 2000000000000101;
const CODIGO = 40000000001;
const claim = (id: number, over: Record<string, unknown> = {}) =>
  mlClaimSchema.parse({
    id,
    type: 'mediations',
    resource_id: ORDER,
    resource: 'order',
    date_created: '2026-12-01T10:00:00.000-03:00',
    ...over,
  });
const devolucao = (...shipments: object[]) => mlClaimReturnSchema.parse({ id: 1, shipments });

function rodar(
  paginas: ReturnType<typeof claim>[][],
  over: { apply?: boolean; getClaimReturns?: ReturnType<typeof vi.fn> } = {},
) {
  const searchClaims = vi.fn(async ({ offset }: { offset: number }) => {
    let inicio = 0;
    const data = paginas.find((p) => {
      const daqui = inicio === offset;
      inicio += p.length;
      return daqui;
    });
    return { paging: {}, data: data ?? [] };
  });
  const getClaimReturns =
    over.getClaimReturns ?? vi.fn(async () => devolucao({ shipment_id: CODIGO }));
  const linhas: Record<string, unknown>[] = [];
  const dormir = vi.fn(async () => {});
  const execucao = processarContaCodigos({
    db: {} as Firestore,
    api: { searchClaims, getClaimReturns } as unknown as MercadoLivreApi,
    integracaoId: 'conta',
    userId: 42,
    desdeIso: '2026-10-29T00:00:00.000Z',
    ateIso: '2026-12-28T00:00:00.000Z',
    apply: over.apply ?? false,
    evidencia: { escrever: (linha) => void linhas.push(linha) },
    log: () => {},
    politica: {
      maxRepeticoes: 1,
      esperaMs: () => 1,
      maxRetryAfterMs: 1,
      orcamentoEsperaMs: 10,
      dormir,
    },
  });
  return { execucao, searchClaims, getClaimReturns, linhas, dormir };
}

beforeEach(() => {
  vi.resetAllMocks();
  h.resolverPedido.mockResolvedValue('ped-1');
  h.novos.mockResolvedValue([String(CODIGO)]);
  h.registrar.mockResolvedValue('gravado');
});

describe('processarContaCodigos', () => {
  it('a dry run names the claim, its pedido and the code, and writes nothing', async () => {
    const { execucao, linhas, searchClaims } = rodar([[claim(1)]]);
    expect((await execucao).desfechos).toMatchObject({ 'a-gravar': 1, gravado: 0 });
    expect(linhas).toEqual([
      {
        kind: 'claim',
        integracaoId: 'conta',
        claimId: 1,
        desfecho: 'a-gravar',
        pedidoId: 'ped-1',
        codigos: [String(CODIGO)],
      },
    ]);
    expect(h.registrar).not.toHaveBeenCalled();
    expect(searchClaims).toHaveBeenCalledWith(
      expect.objectContaining({
        'players.user_id': 42,
        'players.role': 'respondent',
        range: 'date_created:after:2026-10-29T00:00:00.000Z,before:2026-12-28T00:00:00.000Z',
      }),
    );
  });

  it('--apply writes through the importer’s own writer, at the importer’s incidente id', async () => {
    const { execucao } = rodar([[claim(1)]], { apply: true });
    expect((await execucao).desfechos.gravado).toBe(1);
    expect(h.registrar).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      pedidoId: 'ped-1',
      incidenteId: makeIncidenteIdClaim('conta', ORDER, 1),
      codigos: [String(CODIGO)],
    });
  });

  it('walks every page, and ends on an empty one', async () => {
    const { execucao, searchClaims } = rodar([[claim(1), claim(2)], [claim(3)]]);
    expect(await execucao).toMatchObject({ claims: 3, truncado: false });
    expect(searchClaims.mock.calls.map(([p]) => p.offset)).toEqual([0, 2, 3]);
  });

  it('tells apart no return, no code, no pedido, no incidente and nothing new', async () => {
    const getClaimReturns = vi.fn(async (id: number) =>
      id === 2 ? null : id === 3 ? devolucao({}) : devolucao({ shipment_id: CODIGO }),
    );
    h.resolverPedido.mockResolvedValueOnce(null).mockResolvedValue('ped-1');
    h.novos.mockResolvedValueOnce(null).mockResolvedValueOnce([]);
    const { execucao, linhas } = rodar(
      [[claim(1, { related_entities: [] }), ...[2, 3, 4, 5, 6].map((id) => claim(id))]],
      { getClaimReturns },
    );
    await execucao;
    expect(linhas.map((l) => [l.claimId, l.desfecho])).toEqual([
      [3, 'sem-codigo'],
      [4, 'sem-pedido'],
      [5, 'sem-incidente'],
      [6, 'sem-mudanca'],
    ]);
    // Claim 1 said it has no return, so it cost no call.
    expect(getClaimReturns).toHaveBeenCalledTimes(5);
  });

  it('retries a rate limit, reports the claim it could not read and goes on', async () => {
    const limite = new MercadoLivreHttpError('limite', 429, {});
    const getClaimReturns = vi
      .fn()
      .mockRejectedValueOnce(limite) // claim 1, first try
      .mockResolvedValueOnce(devolucao({ shipment_id: CODIGO }))
      .mockRejectedValueOnce(limite) // claim 2, both tries
      .mockRejectedValueOnce(limite)
      .mockResolvedValueOnce(devolucao({ shipment_id: CODIGO }));
    const { execucao, dormir } = rodar([[claim(1), claim(2), claim(3)]], { getClaimReturns });
    expect((await execucao).desfechos).toMatchObject({ 'a-gravar': 2, falha: 1 });
    expect(dormir).toHaveBeenCalledTimes(2);
  });

  it('a dead grant ends the conta instead of failing every claim', async () => {
    const morto = new MercadoLivreReauthRequiredError('refresh_failed', 'x');
    const getClaimReturns = vi.fn().mockRejectedValue(morto);
    const { execucao } = rodar([[claim(1), claim(2)]], { getClaimReturns });
    await expect(execucao).rejects.toBe(morto);
    expect(getClaimReturns).toHaveBeenCalledOnce();
  });
});
