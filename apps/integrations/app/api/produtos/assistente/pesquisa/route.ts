import { NextResponse } from 'next/server';
import { pesquisarComVertex } from '@delfrance/ai/admin';
import {
  CONFIG_IA_MODELO_PADRAO,
  produtoAssistentePesquisaRequestSchema,
  produtoAssistentePesquisaResponseSchema,
} from '@delfrance/schemas';
import { erroAssistente, executarProdutoAssistente } from '@/lib/produtoAssistente/routeSupport';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req: Request): Promise<NextResponse> {
  return executarProdutoAssistente(
    req,
    produtoAssistentePesquisaRequestSchema,
    2048,
    async ({ consulta }, _config, signal) => {
      const resposta = await pesquisarComVertex({
        modelo: CONFIG_IA_MODELO_PADRAO,
        consulta,
        signal,
      });
      const parsed = produtoAssistentePesquisaResponseSchema.safeParse(resposta);
      if (!parsed.success || !parsed.data.resposta.trim()) {
        return erroAssistente(
          502,
          'AI_PESQUISA_SEM_FONTES',
          'A pesquisa não encontrou resultados com fontes verificáveis. Tente outra consulta.',
        );
      }
      return NextResponse.json(parsed.data, { headers: { 'Cache-Control': 'no-store' } });
    },
  );
}
