import { NextResponse } from 'next/server';
import { CONFIG_IA_PRODUTO_DOC_ID } from '@delfrance/schemas';
import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import {
  configProdutoAssistente,
  modeloProdutoAssistente,
} from '@/lib/produtoAssistente/routeSupport';
import { INSTRUCAO_PRODUTO_ASSISTENTE } from '@/lib/produtoAssistente/sugestoes';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.read);
  if ('error' in auth) return auth.error;

  const config = await configProdutoAssistente();
  const modelos = await modeloProdutoAssistente(config, AbortSignal.timeout(10_000));
  return NextResponse.json({
    ...modelos,
    agente: CONFIG_IA_PRODUTO_DOC_ID,
    promptPadrao: INSTRUCAO_PRODUTO_ASSISTENTE,
  });
}
