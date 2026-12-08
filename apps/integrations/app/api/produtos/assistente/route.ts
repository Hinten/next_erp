import { NextResponse } from 'next/server';
import { createVertexGenerateFn } from '@delfrance/ai/admin';
import { produtoAssistenteRequestSchema } from '@delfrance/schemas';
import {
  erroAssistente,
  executarProdutoAssistente,
  modeloProdutoAssistente,
} from '@/lib/produtoAssistente/routeSupport';
import { fotosSaoValidas, sugerirCadastroProduto } from '@/lib/produtoAssistente/sugestoes';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req: Request): Promise<NextResponse> {
  return executarProdutoAssistente(
    req,
    produtoAssistenteRequestSchema,
    9 * 1024 * 1024,
    async (input, config, signal) => {
      if (!fotosSaoValidas(input.fotos ?? [])) {
        return erroAssistente(
          400,
          'AI_FOTO_INVALIDA',
          'As fotos devem ser JPEG, PNG, WebP ou HEIF de até 2 MB cada.',
        );
      }
      const modelo = await modeloProdutoAssistente(config, signal);
      signal.throwIfAborted();
      const resultado = await sugerirCadastroProduto(input, {
        generate: createVertexGenerateFn(),
        modelo: modelo.efetivo.modelo,
        config,
        signal,
      });
      return NextResponse.json(resultado, { headers: { 'Cache-Control': 'no-store' } });
    },
  );
}
