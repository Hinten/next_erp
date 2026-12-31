import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { buscarPorIdentificador, MODOS_BUSCA } from '@delfrance/data/admin/catalogo';
import {
  categoriaCollection,
  grupoDeVariacoesCollection,
  integracaoCollection,
  listaDePrecosCollection,
} from '@delfrance/data/admin/collections';
import { INTEGRACAO_TIPO_LABELS, limparTermoBusca, MAX_PRODUTOS_BUSCA } from '@delfrance/schemas';
import {
  catalogId,
  catalogTool,
  dimensoesNaTransacao,
  readFamily,
  readExtra,
  summary,
  productFields,
  extraFields,
  mediaView,
  fromSnapshot,
  productRef,
  productLink,
} from './catalogBase';
import { McpError } from './types';

const searchSchema = z.strictObject({
  termo: z.string().max(500),
  limite: z.number().int().min(1).max(MAX_PRODUTOS_BUSCA).default(15),
  modo: z.enum(MODOS_BUSCA).default('automatico'),
});
export const buscarProdutos = catalogTool(
  'Busque por prefixo do nome, SKU ou GTIN exato, ID ou caminho do produto, código ML ou MLBU, ID do anúncio Shopee ou ASIN da Amazon. Retorna os IDs reais. Não use coincidências ambíguas para editar.',
  searchSchema,
  'read',
  async (ctx, { termo, limite, modo }) => {
    if (!limparTermoBusca(termo)) throw new McpError('Informe um termo de busca.');
    const { etapa, itens, truncado } = await buscarPorIdentificador(ctx, {
      termo,
      limite,
      modo,
      vinculos: (ctx.bits & PERM.integracao.read) !== 0n,
    });
    return {
      preview: { ...(etapa ? { etapa } : {}), produtos: itens.map(summary), truncado },
    };
  },
);

export const obterProduto = catalogTool(
  'Consulte o cadastro completo por ID do pai ou de uma variação: campos, descrição (extraData), custo, preços, variações e os índices de fotos, vídeos e anexos usados por ver_foto_produto, organizar_fotos e organizar_midia. As fotos de referência ficam em listar_fotos_referencia.',
  z.strictObject({ produtoId: catalogId }),
  'read',
  async (ctx, { produtoId }) => {
    const selected = fromSnapshot(await ctx.tx.get(productRef(ctx, produtoId)));
    const family = await readFamily(ctx, selected.data.paiId || produtoId);
    const extra = await readExtra(ctx, family.parent.id);
    // A kit's weight and box are computed from its components (#2358), never its
    // stored copy. Every child's parent is a root here, so a family with no kit
    // costs no extra read.
    const dimensoes = await dimensoesNaTransacao(ctx, [family.parent, ...family.children]);
    return {
      preview: {
        produtoId: family.parent.id,
        selecionado: produtoId,
        forma: family.forma,
        ...productFields(family.parent.data, dimensoes.get(family.parent.id)),
        extraData: extra.data ? extraFields.parse(extra.data) : null,
        ...mediaView(family.parent.data),
        variacoes: family.children.map((c) => ({
          produtoId: c.id,
          ...productFields(c.data, dimensoes.get(c.id)),
        })),
      },
      links: [productLink(family.parent.id)],
    };
  },
);

/** The account fields an agent may see. Everything else on the document stays unread. */
export const CONTA_FIELDS = ['nome', 'tipo', 'ativo'] as const;
export function contaView(id: string, raw: unknown) {
  const { nome, tipo, ativo } = integracaoCollection.parseRead(raw);
  return { integracaoId: id, nome, tipo: INTEGRACAO_TIPO_LABELS[tipo], ativo };
}

const OPCOES = {
  variacoes: { handle: grupoDeVariacoesCollection, permission: 0n, recusa: '' },
  precos: { handle: listaDePrecosCollection, permission: 0n, recusa: '' },
  contas: {
    handle: integracaoCollection,
    permission: PERM.integracao.read,
    recusa: 'É necessário acesso de leitura a integrações para listar contas.',
  },
  categorias: {
    handle: categoriaCollection,
    permission: PERM.categoria.read,
    recusa: 'É necessário acesso de leitura a categorias para listar categorias.',
  },
};
export const opcoesCatalogo = catalogTool(
  'Consulte por prefixo do nome: grupos e respectivas opções de variação, listas de preço ativas, contas de venda ou categorias de produto.',
  z.strictObject({
    prefixo: z.string().max(180).default(''),
    tipo: z.enum(['variacoes', 'precos', 'contas', 'categorias']),
  }),
  'read',
  async (ctx, { prefixo, tipo }) => {
    const { handle, permission, recusa } = OPCOES[tipo];
    if ((ctx.bits & permission) !== permission) throw new McpError(recusa);
    const byName = handle.ref(ctx.db, {}).orderBy('nome');
    const range = prefixo ? byName.startAt(prefixo).endAt(prefixo + '\uf8ff') : byName;
    const snap = await ctx.tx.get(
      (tipo === 'contas' ? range.select(...CONTA_FIELDS) : range).limit(31),
    );
    return {
      preview: {
        truncado: snap.size > 30,
        opcoes: snap.docs.slice(0, 30).flatMap((s): Record<string, unknown>[] => {
          if (tipo === 'contas') return [contaView(s.id, s.data())];
          if (tipo === 'categorias') {
            const { nome, nomeCompleto } = categoriaCollection.parseRead(s.data());
            return [{ categoriaId: s.id, nome, nomeCompleto }];
          }
          if (tipo === 'precos') {
            const lista = listaDePrecosCollection.parseRead(s.data());
            return lista.ativo ? [{ listaId: s.id, nome: lista.nome }] : [];
          }
          const group = grupoDeVariacoesCollection.parseRead(s.data());
          return [
            {
              grupoId: s.id,
              nome: group.nome,
              opcoes:
                group.variacoes?.map(({ id, nome, codigo }) => ({
                  varianteId: id,
                  nome,
                  codigo: codigo ?? null,
                })) ?? [],
            },
          ];
        }),
      },
    };
  },
);
