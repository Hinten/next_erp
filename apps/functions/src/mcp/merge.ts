import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { idFromRefOrNull } from '@delfrance/schemas';
import { editInput } from './catalogEdit';
import { McpError } from './types';

/**
 * How several proposals for one product become one `propor_edicao_produto` input. Pure: the
 * caller reads the proposals and the live product, and writes the result (`review.ts`).
 */
const partes = editInput.omit({ produtoId: true });
type Edicao = z.infer<typeof editInput>;
type Bag = Record<string, unknown>;

export const mergeInput = z.strictObject({
  propostas: z
    .array(z.strictObject({ id: z.uuid(), revision: z.number().int().positive() }))
    .min(2)
    .max(10),
  ajustes: partes.optional(),
  descartar: z.array(z.string().trim().min(1).max(400)).max(100).optional(),
  motivo: z.string().trim().min(1).max(400).optional(),
});
export type MergeInput = z.infer<typeof mergeInput>;

/** What the operator reads about a merge. Outside `details()`, so approval never compares it. */
export const juncaoSchema = z.object({
  propostas: z.array(
    z.object({ id: z.string(), tool: z.string(), comentario: z.string().optional() }),
  ),
  decisoes: z.array(
    z.object({
      campo: z.string(),
      opcoes: z.array(z.object({ proposta: z.string().nullable(), valor: z.unknown() })),
      escolhido: z.unknown(),
    }),
  ),
  motivo: z.string().optional(),
  /** The call as it was sent, so repeating a `requestId` can be told from reusing it. */
  pedido: z.record(z.string(), z.unknown()),
});
export type Juncao = z.infer<typeof juncaoSchema>;
type Opcao = { proposta: string | null; valor: unknown };
export type Conflito = { campo: string; motivo: string; opcoes: Opcao[] };

/** The part of a stored proposal a merge reads. */
export type Original = {
  id: string;
  tool: string;
  input: Bag;
  preview: Bag;
  comment?: string;
  juncao?: Juncao;
};

const object = (v: unknown): Bag =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Bag) : {};
const lista = (v: unknown): Bag[] => (Array.isArray(v) ? v.map(object) : []);
const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null));
/** The same JSON value, and nothing looser: `'1'` is not `1`, `''` is not `null`. */
const igual = (a: unknown, b: unknown) => isDeepStrictEqual(json(a), json(b));

/** A stored proposal as an edit of its one product, or null when it cannot be merged. */
export function edicaoDe({ tool, input }: Pick<Original, 'tool' | 'input'>): Edicao | null {
  const { produtoId, id, owner, tipo, produtoIds, ...resto } = input;
  const edicao = (): Bag | null => {
    switch (tool) {
      case 'propor_edicao_produto':
        return input;
      case 'propor_alteracao_produto':
        return input;
      case 'propor_alteracao_variacoes':
        return { produtoId, variacoes: resto };
      case 'propor_variacoes':
        return { produtoId, novasVariacoes: resto };
      case 'propor_kit':
        return { produtoId, kit: resto };
      case 'propor_vinculo_tabela':
        return { produtoId, tabelaMedidas: resto };
      case 'organizar_fotos':
        return (owner ?? 'product') === 'product' ? { produtoId: id, fotos: resto } : null;
      case 'organizar_midia':
        return { produtoId: id, [tipo === 'video' ? 'videos' : 'anexos']: resto };
      case 'propor_precos':
        return Array.isArray(produtoIds) && produtoIds.length === 1
          ? { produtoId: produtoIds[0] as unknown, precos: [resto] }
          : null;
      default:
        return null;
    }
  };
  return editInput.safeParse(edicao()).data ?? null;
}

type Campo = { caminho: string[]; valor: unknown };
/**
 * An edit as its smallest independent choices. Two proposals that touch different ones
 * never disagree. A recipe, a chart, a media arrangement, a set of new combinations and the
 * Google data are one choice each: half of one and half of another means nothing.
 */
function achatar(edicao: Partial<Edicao>): Map<string, Campo> {
  const campos: Campo[] = [];
  const por = (caminho: string[], valores: Bag) => {
    for (const [campo, valor] of Object.entries(valores))
      if (valor !== undefined) campos.push({ caminho: [...caminho, campo], valor });
  };
  const { produtoId: _produtoId, alteracoes, variacoes, precos, ...inteiras } = edicao;
  const { extraData, ...dados } = alteracoes ?? {};
  por(['alteracoes'], dados);
  por(['alteracoes', 'extraData'], extraData ?? {});
  for (const { produtoId, ...dados } of variacoes?.variacoes ?? [])
    por(['variacoes', produtoId], dados);
  por(['variacoes'], { ordem: variacoes?.ordem });
  for (const { listaId, regra } of precos ?? []) por(['precos'], { [listaId]: regra });
  por([], inteiras);
  return new Map(campos.map((c) => [c.caminho.join('.'), c]));
}

/** The inverse of {@link achatar}. */
function montar(produtoId: string, campos: Iterable<Campo>): Edicao {
  const alteracoes: Bag = {};
  const extraData: Bag = {};
  const filhos = new Map<string, Bag>();
  const precos: Bag[] = [];
  const inteiras: Bag = {};
  let ordem: unknown;
  for (const { caminho, valor } of campos) {
    const [area, a, b] = caminho as [string, string, string];
    if (area === 'alteracoes') {
      if (caminho.length === 3) extraData[b] = valor;
      else alteracoes[a] = valor;
    } else if (area === 'variacoes') {
      if (caminho.length === 3) filhos.set(a, { ...filhos.get(a), [b]: valor });
      else ordem = valor;
    } else if (area === 'precos') precos.push({ listaId: a, regra: valor });
    else inteiras[area] = valor;
  }
  if (Object.keys(extraData).length) alteracoes.extraData = extraData;
  return editInput.parse({
    produtoId,
    ...inteiras,
    ...(Object.keys(alteracoes).length ? { alteracoes } : {}),
    ...(filhos.size || ordem
      ? {
          variacoes: {
            variacoes: [...filhos].map(([id, dados]) => ({ produtoId: id, ...dados })),
            ...(ordem ? { ordem } : {}),
          },
        }
      : {}),
    ...(precos.length ? { precos } : {}),
  });
}

/**
 * The value a preview shows for one field BEFORE the change. A complete edit keeps each
 * part under its own key and a single tool at the root; `estadoDoProduto` describes the live
 * product in the first form, so one reader answers what was seen and what is there now.
 */
function anterior(tool: string, preview: Bag, [area = '', a = '', b = '']: string[]): unknown {
  const completa = tool === 'propor_edicao_produto';
  const parte = completa ? object(preview[area]) : preview;
  const pai = object(preview.antes);
  const filhos = lista(preview.variacoes).filter((v) => v.antes);
  switch (area) {
    case 'alteracoes':
      if (a === 'extraData') return object(pai.extraData)[b];
      return a === 'categoriaId' ? idFromRefOrNull(pai.categoriaProdutoOuterRef) : pai[a];
    case 'variacoes':
      return a === 'ordem'
        ? preview.ordemAntes
        : object(filhos.find((v) => v.produtoId === a)?.antes)[b];
    case 'novasVariacoes':
      return [pai.grupoDeVariacoesUid, pai.variacoesUid];
    case 'kit':
      return [
        pai.componentes,
        // By id: the order of the variations says nothing about a recipe.
        Object.fromEntries(
          filhos.map((v) => [String(v.produtoId), object(v.antes).componentes ?? null]),
        ),
      ];
    case 'tabelaMedidas':
      return idFromRefOrNull(parte.antes);
    case 'fotos':
      return parte.before;
    case 'precos': {
      const linha = completa ? lista(preview.precos).find((p) => p.listaId === a) : preview;
      return lista(linha?.alteracoes)[0]?.precoAtual;
    }
    default:
      return parte.antes;
  }
}
/** The live value as the agent and the operator read it: a photo by its position and file. */
const mostrar = (area: string, valor: unknown) =>
  area === 'fotos'
    ? lista(valor).map((f, indice) => ({
        indice,
        arquivoId: idFromRefOrNull(f.arquivoOuterRef),
        variacao: f.variantePath ?? null,
      }))
    : (valor ?? null);

const sob = (campo: string, alvo: string) => campo === alvo || campo.startsWith(alvo + '.');

/** The one product all of them edit. Names every proposal that cannot take part. */
export function produtoDaJuncao(rows: Original[]): string {
  const fora = rows.filter((r) => !edicaoDe(r));
  if (fora.length)
    throw new McpError(
      'Não é possível juntar: ' +
        fora.map((r) => r.id + ' (' + r.tool + ')').join(', ') +
        '. Só entram propostas de alteração de um único produto existente: dados, variações, kit, vínculo de tabela, fotos, vídeos, anexos e preços.',
    );
  const ids = [...new Set(rows.map((r) => edicaoDe(r)!.produtoId))];
  if (ids.length > 1)
    throw new McpError(
      'As propostas são de produtos diferentes: ' + ids.join(', ') + '. Junte um produto por vez.',
    );
  return ids[0]!;
}

/**
 * Field by field: what only one proposal changes, or all change alike, is kept. A field the
 * proposals disagree on, or whose stored value is no longer the one a proposal was made
 * from, is the agent's to settle, through `ajustes` or `descartar`. That second check is
 * what keeps "remove photo 2" from removing the photo that has taken that position since.
 * A value the product already has is left out: its tool would refuse it as no change.
 */
export function combinar(
  originais: Original[],
  vivo: Bag,
  { ajustes, descartar = [] }: Pick<MergeInput, 'ajustes' | 'descartar'>,
): { input: Edicao; conflitos: Conflito[]; decisoes: Juncao['decisoes'] } {
  const produtoId = produtoDaJuncao(originais);
  const lidas = originais.map((row) => ({ row, campos: achatar(edicaoDe(row)!) }));
  const meus = achatar(ajustes ?? {});
  const nomes = [...new Set(lidas.flatMap(({ campos }) => [...campos.keys()]))];
  const sobra = descartar.filter((d) => !nomes.some((campo) => sob(campo, d)));
  if (sobra.length)
    throw new McpError(
      'Nenhuma proposta altera: ' +
        sobra.join(', ') +
        '. Campos que podem sair: ' +
        nomes.join(', ') +
        '.',
    );
  const duplos = [...meus.keys()].filter((campo) => descartar.some((d) => sob(campo, d)));
  if (duplos.length)
    throw new McpError('Campo em ajustes e em descartar ao mesmo tempo: ' + duplos.join(', '));

  const final = new Map<string, Campo>();
  const conflitos: Conflito[] = [];
  const decisoes: Juncao['decisoes'] = [];
  for (const campo of nomes) {
    const autoras = lidas.filter(({ campos }) => campos.has(campo));
    const { caminho } = autoras[0]!.campos.get(campo)!;
    const opcoes: Opcao[] = autoras.map(({ row, campos }) => ({
      proposta: row.id,
      valor: campos.get(campo)!.valor,
    }));
    const atual = anterior('propor_edicao_produto', vivo, caminho);
    // A variation the proposal itself creates is named after it, so its id changes here.
    const citaNova = autoras.some(({ row, campos }) =>
      JSON.stringify([campo, campos.get(campo)!.valor]).includes(row.id + '-v'),
    );
    const salvo = opcoes.every((o) => igual(o.valor, atual));
    const divergem = opcoes.some((o) => !igual(o.valor, opcoes[0]!.valor));
    const mudou =
      !salvo && autoras.some(({ row }) => !igual(anterior(row.tool, row.preview, caminho), atual));
    if (mudou) opcoes.push({ proposta: null, valor: mostrar(caminho[0]!, atual) });
    const meu = meus.get(campo);
    if (meu) {
      final.set(campo, meu);
      if (opcoes.some((o) => !igual(o.valor, meu.valor)))
        decisoes.push({ campo, opcoes, escolhido: meu.valor });
    } else if (descartar.some((d) => sob(campo, d)))
      decisoes.push({ campo, opcoes, escolhido: 'Não alterar' });
    else if (divergem || mudou || citaNova)
      conflitos.push({
        campo,
        motivo: [
          ...(divergem ? ['As propostas dão valores diferentes.'] : []),
          ...(mudou ? ['O cadastro mudou depois da proposta (proposta null = valor atual).'] : []),
          ...(citaNova
            ? [
                'Cita pelo ID uma variação que a própria proposta cria, e esse ID muda na junção: envie o campo em ajustes sem esse ID ou descarte-o.',
              ]
            : []),
        ].join(' '),
        opcoes,
      });
    else if (!salvo) final.set(campo, { caminho, valor: opcoes[0]!.valor });
  }
  for (const [campo, meu] of meus) final.set(campo, meu);
  if (!final.size && !conflitos.length)
    throw new McpError(
      'Não sobra nenhuma alteração: o cadastro já tem os valores propostos ou todos foram descartados. Retire as propostas com retirar_proposta.',
    );
  return { input: montar(produtoId, final.values()), conflitos, decisoes };
}

/** What the merged proposal records of its originals, and of the merges they came from. */
export function registro(
  originais: Original[],
  decisoes: Juncao['decisoes'],
  pedido: Bag,
  motivo?: string,
): Juncao {
  const anteriores = originais.flatMap((o) => o.juncao ?? []);
  const novas = new Set(decisoes.map((d) => d.campo));
  return {
    propostas: [
      ...originais.map(({ id, tool, comment }) => ({
        id,
        tool,
        ...(comment ? { comentario: comment } : {}),
      })),
      ...anteriores.flatMap((j) => j.propostas),
    ],
    decisoes: [
      ...decisoes,
      ...anteriores.flatMap((j) => j.decisoes).filter((d) => !novas.has(d.campo)),
    ],
    ...(motivo ? { motivo } : {}),
    pedido,
  };
}
