import { expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { SEVERIDADE_AVISO, TIPO_AVISO, avisoSchema, type TipoAviso } from '@delfrance/schemas';

const h = vi.hoisted(() => ({ avisos: [] as unknown[] }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  query: () => 'avisos',
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: { uid: 'op' } }) }));
vi.mock('@/lib/data/avisoCollection', () => ({
  avisoCollection: { ref: vi.fn() },
  avisosLeituraCollection: { docRef: () => 'leitura' },
}));
vi.mock('@delfrance/data/hooks', () => ({
  useSnapshot: () => ({ data: h.avisos, loading: false, error: undefined }),
  useDocSnapshot: () => ({ data: { id: 'op', data: null }, loading: false, error: undefined }),
}));
import { useAvisos } from './useAvisos';

const linha = (id: string, tipo: TipoAviso, destinatarioUid: string | null = null) => ({
  id,
  data: avisoSchema.parse({
    tipo,
    severidade: SEVERIDADE_AVISO.atencao,
    criadoEm: 1,
    atualizadoEm: 1,
    destinatarioUid,
  }),
});

it('neither lists nor counts a listing violation, whose place is /produtos/problemas', () => {
  h.avisos = [
    linha('violacao', TIPO_AVISO.anuncioComViolacao),
    linha('autorizacao', TIPO_AVISO.shopeeAutorizacaoExpirando),
    linha('de-outro', TIPO_AVISO.shopeeAutorizacaoExpirando, 'outro'),
  ];
  const { result } = renderHook(() => useAvisos());
  expect(result.current.rows.map((r) => r.id)).toEqual(['autorizacao']);
  expect(result.current.naoLidos).toBe(1);
});
