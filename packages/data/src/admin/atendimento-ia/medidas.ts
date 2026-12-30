import { z } from 'zod';
import { lerRefTabelaDeMedidas, medidasParaCliente } from '@delfrance/schemas';
import { CatalogoError, lerTabelaDeMedidas, type LeituraCatalogo } from '../catalogo';
import { ferramenta, lerCatalogo, RecusaAtendenteError, type ContextoAtendente } from './contexto';
import { familiaVisivel } from './familiaVisivel';
import { anexarImagem, imagemParaEnviar } from './imagem';

const SEM_MEDIDAS =
  'Este produto não tem medidas cadastradas. Não estime: ofereça passar para uma pessoa.';

async function tabelaDoProduto(ctx: LeituraCatalogo, ref: unknown) {
  const lida = lerRefTabelaDeMedidas(ref);
  if (lida.tipo !== 'tabela') throw new RecusaAtendenteError(SEM_MEDIDAS);
  try {
    return (await lerTabelaDeMedidas(ctx, lida.id)).tabela;
  } catch (err) {
    if (err instanceof CatalogoError) throw new RecusaAtendenteError(SEM_MEDIDAS);
    throw err;
  }
}

export function consultarMedidas(ctx: ContextoAtendente) {
  return ferramenta({
    descricao:
      'Mostra as medidas de cada tamanho de um produto encontrado por buscar_produtos. "medidasDe" diz se são do corpo da pessoa ou da peça: deixe isso claro ao cliente. Com enviarImagem, a imagem da tabela segue junto com a resposta, se houver (só uma por resposta). Sem medidas escritas, a imagem segue sozinha: não invente números.',
    schema: z.object({
      produtoId: z.string().min(1).max(200),
      enviarImagem: z.boolean().default(false),
    }),
    async executar({ produtoId, enviarImagem }) {
      const lido = await lerCatalogo(ctx.db, async (leitura) => {
        const familia = await familiaVisivel(leitura, produtoId);
        const tabela = await tabelaDoProduto(leitura, familia.parent.data.tabelaDeMedidasModaUid);
        const { parent, children } = familia;
        const tabelas = medidasParaCliente(
          tabela.tabelasDeMedidasMercadoLivre,
          (children.length > 0 ? children : [parent]).map((i) => i.data.variacoesUid ?? []),
        );
        // With no measures to write, the picture is the only answer there is.
        const querImagem = enviarImagem || tabelas.length === 0;
        const imagem = querImagem
          ? await imagemParaEnviar(leitura, tabela.fotos?.slice(0, 1))
          : null;
        if (tabelas.length === 0 && !imagem) throw new RecusaAtendenteError(SEM_MEDIDAS);
        return { parent, tabelas, querImagem, imagem };
      });
      const { parent, tabelas } = lido;
      ctx.memoria.medidas.set(parent.id, tabelas);
      return {
        produtoId: parent.id,
        nome: parent.data.nome,
        tabelas,
        ...(lido.querImagem ? { imagem: anexarImagem(ctx.memoria, lido.imagem) } : {}),
      };
    },
  });
}
