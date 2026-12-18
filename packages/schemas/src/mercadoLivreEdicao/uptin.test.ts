import { describe, expect, it } from 'vitest';
import { isEligibleUptin, mlUptinPreview, mlUptinSend, type MlUptinPreview } from './preflight';

const first = { id: '123', produtoId: 'p01', linkDocId: 'v1', sku: null };
const second = { id: '1234', produtoId: 'p1', linkDocId: 'v2', sku: 'CAM-G' };
const item: MlUptinPreview = {
  integracaoId: 'loja',
  produtoId: 'pai',
  linkDocId: 'anuncio',
  itemId: 'MLB123',
  sellerId: 17,
  estado: 'elegivel',
  status: 'active',
  variacoes: [first, second],
  bloqueios: [],
  versao: 'd'.repeat(64),
};

describe('UPtin eligibility shared by the reviewer and migration handlers', () => {
  it('preserves exact member identifiers even without an SKU', () => {
    expect(isEligibleUptin(mlUptinPreview.parse(item))).toBe(true);
  });

  it.each<Partial<MlUptinPreview>>([
    { estado: 'pendente' },
    { estado: 'bloqueado' },
    { estado: 'concluida' },
    { status: null },
    { status: 'closed' },
    { bloqueios: ['Anúncio em migração.'] },
    { variacoes: [] },
    { variacoes: [first, { ...second, id: first.id }] },
    { variacoes: [first, { ...second, produtoId: first.produtoId }] },
  ])('rejects incomplete, ambiguous or unavailable offers %j', (change) => {
    expect(isEligibleUptin({ ...item, ...change })).toBe(false);
  });

  it('accepts an initial and consumed envelope and rejects unknown or ambiguous dispatch flags', () => {
    const send = { uptin: item, attempt: '4ce483c9-a757-474a-868a-145602acaca2' };
    expect(mlUptinSend.parse(send)).toEqual(send);
    const consumed = { ...send, consumed: true, erro: 'Sem permissão.' };
    expect(mlUptinSend.parse(consumed)).toEqual(consumed);
    expect(mlUptinSend.safeParse({ ...send, consumed: null }).success).toBe(false);
    expect(mlUptinSend.safeParse({ ...send, approved: true }).success).toBe(false);
  });
});
