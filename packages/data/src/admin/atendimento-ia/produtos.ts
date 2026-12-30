import { z } from 'zod';
import {
  fotosForVariacao,
  parseFakePath,
  precoDoProdutoNaLista,
  rotuloDaVariacao,
  type GrupoComId,
} from '@delfrance/schemas';
import { grupoDeVariacoesCollection } from '../collections';
import {
  buscarFamiliasPorTexto,
  buscarPorIdentificador,
  catalogId,
  disponibilidadeDaFamilia,
  readExtra,
  readProducts,
  type Item,
  type LeituraCatalogo,
} from '../catalogo';
import { ferramenta, lerCatalogo, RecusaAtendenteError, type ContextoAtendente } from './contexto';
import { familiaComPreco, familiaVisivel, mostravel, type FamiliaVisivel } from './familiaVisivel';
import { anexarImagem, imagemParaEnviar } from './imagem';

const MAX_RESULTADOS = 8;
/** More than are shown, because the hidden and the unpriced are dropped after. */
const MAX_CANDIDATOS = 24;
const MAX_DESCRICAO = 1_500;

const SEM_LISTA =
  'Esta conta não tem lista de preços, então nenhum produto pode ser oferecido. Passe para uma pessoa.';

function listaDePrecos(ctx: ContextoAtendente): string {
  if (!ctx.listaDePrecosId) throw new RecusaAtendenteError(SEM_LISTA);
  return ctx.listaDePrecosId;
}

export function buscarProdutos(ctx: ContextoAtendente) {
  return ferramenta({
    descricao:
      'Procura produtos à venda pelo nome, SKU, código de barras ou código de um anúncio. Use poucas palavras, como estão no nome do produto ("camiseta preta"), sem preço nem quantidade. Se nada aparecer, tente outra palavra. Para ver cores, tamanhos e disponibilidade, use detalhar_produto.',
    schema: z.object({ termo: z.string().trim().min(2).max(120) }),
    async executar({ termo }) {
      const listaId = listaDePrecos(ctx);
      const texto = await (ctx.buscarTexto ?? buscarFamiliasPorTexto)(ctx.db, termo);
      const { achados, truncado } = await lerCatalogo(ctx.db, async (leitura) => {
        const exatos = await buscarPorIdentificador(leitura, {
          termo,
          limite: MAX_CANDIDATOS,
          vinculos: true,
        });
        const ids = [
          ...new Set([...exatos.itens.map((i) => i.data.paiId || i.id), ...texto.ids]),
        ].filter((id) => catalogId.safeParse(id).success);
        const candidatos = ids.slice(0, MAX_CANDIDATOS);
        const lidos = await readProducts(leitura, candidatos);
        const comPreco = await Promise.all(
          candidatos.map(async (id) => {
            const pai = lidos.get(id);
            if (!pai || !mostravel(pai)) return null;
            const oferta = await familiaComPreco(leitura, pai, listaId);
            if (!oferta) return null;
            // Only when the term names one variation and nothing else of the family: the
            // start of a name, or a listing, matches many.
            const [hit, ...outros] = exatos.itens.filter((i) => (i.data.paiId || i.id) === id);
            const daVariacao = hit?.data.paiId && outros.length === 0 && !oferta.familia.implicit;
            return { pai, ...oferta, variacaoId: daVariacao ? hit.id : null };
          }),
        );
        const achados = comPreco.filter((a) => a !== null);
        return {
          achados: achados.slice(0, MAX_RESULTADOS),
          truncado:
            exatos.truncado ||
            texto.truncado ||
            ids.length > candidatos.length ||
            achados.length > MAX_RESULTADOS,
        };
      });
      return {
        produtos: achados.map(({ pai, preco, aPartirDe, variacaoId }) => {
          // "From" is not a price anyone can buy at, so it cannot be quoted yet.
          if (!aPartirDe) ctx.memoria.produtos.set(pai.id, { nome: pai.data.nome, preco });
          return {
            produtoId: pai.id,
            nome: pai.data.nome,
            preco,
            aPartirDe,
            ...(variacaoId ? { variacaoId } : {}),
          };
        }),
        truncado,
      };
    },
  });
}

async function lerGrupos(ctx: LeituraCatalogo, itens: readonly Item[]): Promise<GrupoComId[]> {
  const ids = new Set(
    itens.flatMap((i) => (i.data.variacoesUid ?? []).map((uid) => parseFakePath(uid)?.grupoId)),
  );
  const refs = [...ids]
    .filter((id) => id !== undefined && catalogId.safeParse(id).success)
    .map((id) => grupoDeVariacoesCollection.docRef(ctx.db, {}, id!));
  if (refs.length === 0) return [];
  return (await ctx.tx.getAll(...refs))
    .filter((s) => s.exists)
    .map((s) => ({ id: s.id, data: grupoDeVariacoesCollection.parseRead(s.data(), s.ref.path) }));
}

/**
 * The photos to choose from. A variation never gets one tagged for another option:
 * `fotosForVariacao` would, because a marketplace must have some picture, but a
 * customer who asked for blue would read the black one as blue.
 */
function fotosDoPedido({ pedido, parent, implicit, variacoes }: FamiliaVisivel) {
  if (!variacoes.includes(pedido))
    return fotosForVariacao(parent.data.fotos, implicit?.data.fotos, null);
  const chave = (uid: string | null | undefined) => {
    const p = uid ? parseFakePath(uid) : null;
    return p && `${p.grupoId}/${p.varianteId}`;
  };
  const opcoes = new Set((pedido.data.variacoesUid ?? []).map(chave));
  return fotosForVariacao(
    pedido.data.fotos,
    parent.data.fotos?.filter((f) => !f.variantePath || opcoes.has(chave(f.variantePath))),
    pedido.data.variacoesUid,
  );
}

/** A family converted from one old record keeps its description on the only unit. */
async function lerDescricao(ctx: LeituraCatalogo, { parent, implicit }: FamiliaVisivel) {
  for (const item of implicit ? [parent, implicit] : [parent]) {
    const texto = (await readExtra(ctx, item.id)).data?.descricao;
    if (typeof texto === 'string' && texto.trim() !== '') return texto.slice(0, MAX_DESCRICAO);
  }
  return null;
}

export function detalharProduto(ctx: ContextoAtendente) {
  return ferramenta({
    descricao:
      'Mostra um produto encontrado por buscar_produtos: descrição, variações (cor, tamanho), preço e se está disponível. "preco" nulo quer dizer que só uma pessoa pode informar; "nao_informada" quer dizer que não se sabe se há estoque. Com enviarFoto, uma foto segue junto com a resposta (só uma por resposta): para a foto de uma cor, use o produtoId da variação.',
    schema: z.object({
      produtoId: z.string().min(1).max(200),
      enviarFoto: z.boolean().default(false),
    }),
    async executar({ produtoId, enviarFoto }) {
      const listaId = listaDePrecos(ctx);
      const lido = await lerCatalogo(ctx.db, async (leitura) => {
        const familia = await familiaVisivel(leitura, produtoId);
        const [descricao, grupos, disponiveis, imagem] = await Promise.all([
          lerDescricao(leitura, familia),
          lerGrupos(leitura, familia.variacoes),
          ctx.depositoId
            ? disponibilidadeDaFamilia(leitura, familia, ctx.depositoId)
            : Promise.resolve(null),
          enviarFoto ? imagemParaEnviar(leitura, fotosDoPedido(familia)) : Promise.resolve(null),
        ]);
        return { familia, descricao, grupos, disponiveis, imagem };
      });
      const { parent, implicit, variacoes } = lido.familia;
      const vender = (unidade: Item, idNaResposta: string, nome: string) => {
        const preco = precoDoProdutoNaLista(unidade.data, parent.data, listaId);
        if (preco !== null) ctx.memoria.produtos.set(idNaResposta, { nome, preco });
        const disponivel = lido.disponiveis?.get(unidade.id);
        return {
          preco,
          disponibilidade:
            disponivel === undefined ? 'nao_informada' : disponivel ? 'disponivel' : 'indisponivel',
        };
      };
      const nome = parent.data.nome;
      return {
        produtoId: parent.id,
        nome,
        descricao: lido.descricao,
        ...(variacoes.length === 0
          ? vender(implicit ?? parent, parent.id, nome)
          : {
              variacoes: variacoes.map((v) => {
                const rotulo =
                  rotuloDaVariacao(v.data.variacoesUid, lido.grupos) ?? v.data.nome ?? '';
                return {
                  produtoId: v.id,
                  nome: rotulo,
                  ...vender(v, v.id, `${nome} (${rotulo})`),
                };
              }),
            }),
        ...(enviarFoto ? { foto: anexarImagem(ctx.memoria, lido.imagem) } : {}),
      };
    },
  });
}
