import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
} from '@delfrance/integrations-mercado-livre';
import { ESTADO_NFE } from '@delfrance/schemas';

import { chavesDeVendaDoPedido, lerNotaNoEnvio, mlJaTemANota } from './notaNoEnvio';

// Synthetic keys: the right shape, no real issuer.
const CHAVE = `352612${'0'.repeat(12)}${'1'.repeat(26)}`;
const QUASE_IGUAL = `${CHAVE.slice(0, 43)}2`;

const apiQueResponde = (nota: Record<string, unknown>) => ({
  getShipmentInvoiceData: vi.fn(async () => nota),
});

describe('lerNotaNoEnvio', () => {
  it('our chave → mesma; one digit away → outra', async () => {
    const api = apiQueResponde({ id: 9, status: 'x', fiscal_key: CHAVE });
    expect(await lerNotaNoEnvio(api, '123', [CHAVE])).toEqual({
      situacao: 'mesma',
      nota: { id: 9, status: 'x', fiscal_key: CHAVE },
    });
    expect(api.getShipmentInvoiceData).toHaveBeenCalledExactlyOnceWith('123');
    expect((await lerNotaNoEnvio(api, '123', [QUASE_IGUAL])).situacao).toBe('outra');
  });

  it('matches any of the pedido’s chaves, not only the first', async () => {
    const api = apiQueResponde({ id: 9, fiscal_key: CHAVE });
    expect((await lerNotaNoEnvio(api, '123', [QUASE_IGUAL, CHAVE])).situacao).toBe('mesma');
  });

  it('404 and an empty record → nenhuma', async () => {
    const api404 = {
      getShipmentInvoiceData: vi.fn(async () => {
        throw new MercadoLivreHttpError('ML 404', 404, null);
      }),
    };
    expect(await lerNotaNoEnvio(api404, '123', [CHAVE])).toEqual({
      situacao: 'nenhuma',
      nota: null,
    });
    expect((await lerNotaNoEnvio(apiQueResponde({}), '123', [CHAVE])).situacao).toBe('nenhuma');
  });

  it('a chave that cannot be compared → sem-chave, never outra', async () => {
    for (const nota of [
      { id: 9 },
      { id: 9, fiscal_key: null },
      { id: 9, fiscal_key: 3.526120000000001e43 },
      { id: 9, fiscal_key: CHAVE.slice(1) },
    ]) {
      expect((await lerNotaNoEnvio(apiQueResponde(nota), '123', [CHAVE])).situacao).toBe(
        'sem-chave',
      );
    }
    const legivel = apiQueResponde({ id: 9, fiscal_key: CHAVE });
    expect((await lerNotaNoEnvio(legivel, '123', [])).situacao).toBe('sem-chave');
  });

  it('any other failure is thrown, never read as "no note"', async () => {
    for (const erro of [
      new MercadoLivreHttpError('ML 403', 403, null),
      new MercadoLivreHttpError('ML 500', 500, null),
      new MercadoLivreNetworkError('down'),
    ]) {
      const api = {
        getShipmentInvoiceData: vi.fn(async () => {
          throw erro;
        }),
      };
      await expect(lerNotaNoEnvio(api, '123', [CHAVE])).rejects.toBe(erro);
    }
  });
});

describe('chavesDeVendaDoPedido', () => {
  const proc = (chave: string, finNFe = '1') =>
    `<nfeProc><NFe><infNFe versao="4.00" Id="NFe${chave}"><ide><tpNF>1</tpNF><tpAmb>1</tpAmb>` +
    `<finNFe>${finNFe}</finNFe></ide></infNFe></NFe></nfeProc>`;

  it('returns only the chaves of approved production sale notes', async () => {
    const docs = [
      { estado: ESTADO_NFE.aprovada, xml_nfe_proc: proc(CHAVE) },
      { estado: ESTADO_NFE.cancelada, xml_nfe_proc: proc(QUASE_IGUAL) },
      { estado: ESTADO_NFE.aprovada, xml_nfe_proc: proc(QUASE_IGUAL, '4') },
      { estado: ESTADO_NFE.aprovada, xml_nfe_proc: null },
    ];
    const paths: string[] = [];
    const db = {
      collection: (path: string) => {
        paths.push(path);
        return { get: async () => ({ docs: docs.map((d) => ({ data: () => d })) }) };
      },
    } as unknown as Firestore;
    expect(await chavesDeVendaDoPedido(db, 'p1')).toEqual([CHAVE]);
    expect(paths).toEqual(['pedidos/p1/nfev4']);
  });
});

describe('mlJaTemANota', () => {
  it.each([
    ['mesma', true],
    ['sem-chave', true],
    ['outra', false],
    ['nenhuma', false],
  ] as const)('%s → %s', (situacao, esperado) => {
    expect(mlJaTemANota({ situacao, nota: null })).toBe(esperado);
  });
});
