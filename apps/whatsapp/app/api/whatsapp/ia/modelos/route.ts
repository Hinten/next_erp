import { NextResponse } from 'next/server';
import { resolveModelo } from '@delfrance/ai';
import {
  createVertexListModelsFn,
  getAiModelosCached,
  modelosParaValidacao,
} from '@delfrance/ai/admin';
import { configAtendimentoIaCollection } from '@delfrance/data/admin/collections';
import {
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID,
  CONFIG_IA_MODELO_PADRAO,
  configAtendimentoIaParaEditar,
} from '@delfrance/schemas';
import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';

export const dynamic = 'force-dynamic';

/** The models the settings page offers, and the one a new session would use. */
export async function GET(req: Request) {
  const auth = await verifyCaller(req, PERM.integracao.read);
  if ('error' in auth) return auth.error;
  const [lista, snap] = await Promise.all([
    getAiModelosCached(createVertexListModelsFn()),
    configAtendimentoIaCollection
      .docRef(getAdminFirestore(), {}, CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID)
      .get(),
  ]);
  const { modelo } = configAtendimentoIaParaEditar(snap.data()).config;
  return NextResponse.json({
    ...lista,
    efetivo: {
      ...resolveModelo({
        stored: modelo,
        padrao: CONFIG_IA_MODELO_PADRAO,
        disponiveis: modelosParaValidacao(lista),
      }),
      origem: modelo === null ? 'padrao' : 'config',
      padrao: CONFIG_IA_MODELO_PADRAO,
    },
  });
}
