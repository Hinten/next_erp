import { z } from 'zod';
import {
  atributosParaGravarShopee,
  atributosVisiveisShopee,
  DATE_FORMAT_TYPE_ATRIBUTO_SHOPEE,
  decimalShopeeDaTela,
  decimalShopeeParaTela,
  FORMAT_TYPE_COM_UNIDADE_SHOPEE,
  INPUT_VALIDATION_TYPE_ATRIBUTO_SHOPEE,
  lerAtributosArmazenadosShopee,
  lerDataDeAtributoShopee,
  ORIGEM_VALOR_ATRIBUTO_SHOPEE,
  timestampDeDataShopee,
  TIPO_PROBLEMA_ATRIBUTO_SHOPEE,
  tipoDeEntradaShopee,
  validarAtributosShopee,
  type ArvoreAtributosShopee,
  type AtributoDto,
  type AtributoLidoShopee,
  type AtributoShopeeRequisicao,
  type TipoProblemaAtributoShopee,
  type ValorAtributoShopee,
} from '@delfrance/schemas';
import { Problems } from './problems';
import { McpError } from './types';

const FORMATO = INPUT_VALIDATION_TYPE_ATRIBUTO_SHOPEE;
const PROBLEMA = TIPO_PROBLEMA_ATRIBUTO_SHOPEE;

const change = z.strictObject({
  attribute_id: z.number().int().positive(),
  /** An empty list removes the attribute from the listing. */
  values: z
    .array(
      z.strictObject({
        value_id: z.number().int().positive().nullish(),
        value_name: z.string().trim().min(1).max(500).nullish(),
        value_unit: z.string().trim().min(1).max(40).nullish(),
      }),
    )
    .max(50),
});
export const shopeeAttributeChanges = z.array(change).max(100);
type Change = z.infer<typeof change>;

/* ------------------------------- what the agent reads ------------------------------- */

/** Suggestions shown for an attribute that also takes free text. A closed list is never cut. */
const MAX_SUGGESTIONS = 50;

const soMes = (attr: AtributoDto) =>
  attr.attributeInfo?.dateFormatType === DATE_FORMAT_TYPE_ATRIBUTO_SHOPEE.mesAno;
function formato(attr: AtributoDto): string | null {
  switch (attr.attributeInfo?.inputValidationType ?? 0) {
    case FORMATO.inteiro:
      return 'inteiro';
    case FORMATO.decimal:
      return 'decimal com vírgula (1,5)';
    case FORMATO.data:
      return soMes(attr) ? 'data MM/AAAA' : 'data DD/MM/AAAA';
    default:
      return null;
  }
}

/** One attribute as the agent fills it in, with the ones each option unlocks. */
export function attributeView(attr: AtributoDto): Record<string, unknown> {
  const info = attr.attributeInfo;
  const entrada = tipoDeEntradaShopee(info);
  const opcoes = attr.attributeValueList;
  const mostradas =
    entrada.conhecida && entrada.aceitaPersonalizado ? opcoes.slice(0, MAX_SUGGESTIONS) : opcoes;
  const comoTexto = formato(attr);
  return {
    attribute_id: attr.attributeId,
    nome: attr.name,
    ...(attr.mandatory ? { obrigatorio: true } : {}),
    tipo: !entrada.conhecida
      ? 'naoEditavel'
      : !entrada.listaFornecida
        ? 'texto'
        : entrada.aceitaPersonalizado
          ? 'listaOuTexto'
          : 'lista',
    ...(entrada.conhecida && entrada.multipla ? { maximoDeValores: info?.maxValueCount } : {}),
    ...(comoTexto ? { formato: comoTexto } : {}),
    ...(info?.formatType === FORMAT_TYPE_COM_UNIDADE_SHOPEE
      ? { unidades: info.attributeUnitList ?? [] }
      : {}),
    ...(mostradas.length
      ? {
          opcoes: mostradas.map((v) => ({
            value_id: v.valueId,
            nome: v.name,
            ...(v.childAttributeList.length
              ? { desbloqueia: v.childAttributeList.map(attributeView) }
              : {}),
          })),
        }
      : {}),
    ...(mostradas.length < opcoes.length ? { totalOpcoes: opcoes.length } : {}),
    ...(info?.introduction ? { dica: info.introduction } : {}),
  };
}

/** A stored value in words. `attr` is null when the category does not show the attribute. */
function valueText(valor: ValorAtributoShopee, attr: AtributoDto | null): string {
  const unidade = valor.value_unit ? ' ' + valor.value_unit : '';
  if (valor.value_id !== 0) {
    const opcao = attr?.attributeValueList.find((v) => v.valueId === valor.value_id);
    return (opcao?.name ?? 'Opção ' + String(valor.value_id)) + unidade;
  }
  const nome = valor.original_value_name ?? '';
  const tipo = attr?.attributeInfo?.inputValidationType;
  if (tipo === FORMATO.decimal) return decimalShopeeParaTela(nome) + unidade;
  if (tipo === FORMATO.data) {
    const data = lerDataDeAtributoShopee(nome, attr?.attributeInfo?.dateFormatType);
    if (data) {
      const partes = [data.dia, data.mes].flatMap((n) => (n === null ? [] : [n]));
      return [...partes.map((n) => String(n).padStart(2, '0')), data.ano].join('/');
    }
  }
  return nome + unidade;
}

/** The attributes of a listing, named by its category when that was read. */
export function storedAttributesView(bruto: unknown, arvore: ArvoreAtributosShopee | null) {
  const { atributos } = lerAtributosArmazenadosShopee(bruto);
  const visiveis = arvore ? atributosVisiveisShopee(arvore, atributos) : [];
  return atributos.map(({ attributeId, valores }) => {
    const visivel = visiveis.find((v) => v.atributo.attributeId === attributeId);
    return {
      attribute_id: attributeId,
      nome: visivel?.nome ?? 'Atributo ' + String(attributeId),
      valores: valores.map(({ valor }) => ({
        value_id: valor.value_id || null,
        texto: valueText(valor, visivel?.atributo ?? null),
      })),
    };
  });
}

/* ------------------------------- what the agent sends ------------------------------- */

const MENSAGEM: Record<TipoProblemaAtributoShopee, string | null> = {
  // Missing ones are a pendência of the listing, never a refusal; the publish converts the date.
  [PROBLEMA.obrigatorioAusente]: null,
  [PROBLEMA.dataEmFormatoDeLeitura]: null,
  [PROBLEMA.obrigatorioRequerBusca]:
    'a Shopee só oferece os valores por busca: preencha no Seller Centre.',
  [PROBLEMA.personalizadoNaoPermitido]: 'só aceita uma das opções, em value_id.',
  [PROBLEMA.valorForaDaLista]: 'a opção não existe nesta categoria.',
  [PROBLEMA.valoresDemais]: 'tem valores demais.',
  [PROBLEMA.unidadeInvalida]: 'precisa de uma das unidades do atributo.',
  [PROBLEMA.tipoDeValor]: 'o valor não está no formato pedido.',
  [PROBLEMA.filhoSemPai]: 'depende de uma opção de outro atributo que não está escolhida.',
  [PROBLEMA.foraDaCategoria]: 'não existe nesta categoria.',
};
const dito = (nome: string, mensagem: string) => 'Atributo ' + nome + ': ' + mensagem;

/** What is wrong with a listing's attributes, beside a missing mandatory one. */
export function attributeProblems(
  arvore: ArvoreAtributosShopee,
  lidos: readonly AtributoLidoShopee[],
  only?: ReadonlySet<number>,
) {
  return validarAtributosShopee(arvore, lidos).flatMap(({ attributeId, nome, tipo }) => {
    const mensagem = MENSAGEM[tipo];
    return mensagem && (!only || only.has(attributeId)) ? [dito(nome, mensagem)] : [];
  });
}

/** One value as it is stored. */
function valueToStore(attr: AtributoDto, sent: Change['values'][number]): ValorAtributoShopee {
  const info = attr.attributeInfo;
  const entrada = tipoDeEntradaShopee(info);
  const { value_id: id, value_name: name, value_unit: unit } = sent;
  if (!entrada.conhecida) throw new McpError('não pode ser editado pelo ERP.');
  if ((id == null) === (name == null))
    throw new McpError('envie value_id de uma opção ou value_name, um dos dois.');
  // Text equal to an option IS that option: a custom copy of it would unlock nothing.
  const opcao = attr.attributeValueList.find((v) =>
    id == null ? v.valueId !== 0 && v.name === name : v.valueId === id,
  );
  if (opcao) return { value_id: opcao.valueId };
  if (id != null) throw new McpError(MENSAGEM[PROBLEMA.valorForaDaLista]!);
  if (!entrada.aceitaPersonalizado)
    throw new McpError(MENSAGEM[PROBLEMA.personalizadoNaoPermitido]!);

  let texto: string | null = name!;
  if (info?.inputValidationType === FORMATO.decimal) texto = decimalShopeeDaTela(texto);
  if (info?.inputValidationType === FORMATO.data) {
    const data = lerDataDeAtributoShopee(texto, info.dateFormatType);
    // Digits alone would read as a Unix timestamp: only a written date is accepted.
    texto =
      data?.forma === 'leitura' && (data.dia === null) === soMes(attr)
        ? timestampDeDataShopee(data)
        : null;
  }
  if (texto === null) throw new McpError('envie como ' + formato(attr) + '.');
  const comUnidade = info?.formatType === FORMAT_TYPE_COM_UNIDADE_SHOPEE;
  if (comUnidade ? !info.attributeUnitList?.includes(unit ?? '') : unit != null)
    throw new McpError(
      comUnidade ? MENSAGEM[PROBLEMA.unidadeInvalida]! : 'não tem unidade: omita value_unit.',
    );
  return { value_id: 0, original_value_name: texto, ...(unit ? { value_unit: unit } : {}) };
}

/**
 * The whole attribute list a listing stores after `changes`, or a refusal naming every
 * wrong attribute. The ones not sent stay as they are, unless a changed option hides them.
 */
export function applyShopeeAttributes(
  arvore: ArvoreAtributosShopee,
  guardados: readonly AtributoLidoShopee[],
  changes: readonly Change[],
): AtributoShopeeRequisicao[] {
  const problems = new Problems();
  const enviados = new Set(changes.map((c) => c.attribute_id));
  if (enviados.size < changes.length) problems.add('Envie cada atributo uma vez só.');
  const removidos = new Set(changes.flatMap((c) => (c.values.length ? [] : [c.attribute_id])));
  let lidos = guardados.filter((a) => !removidos.has(a.attributeId));
  const faltam = new Map(changes.flatMap((c) => (c.values.length ? [[c.attribute_id, c]] : [])));
  // Tree order puts a parent before what its options unlock, so each value is read
  // against the attribute the final choices show.
  while (faltam.size) {
    const visivel = atributosVisiveisShopee(arvore, lidos).find((v) =>
      faltam.has(v.atributo.attributeId),
    );
    if (!visivel) break;
    const { atributo, nome } = visivel;
    const { values } = faltam.get(atributo.attributeId)!;
    faltam.delete(atributo.attributeId);
    lidos = lidos.filter((a) => a.attributeId !== atributo.attributeId);
    try {
      const valores = values.map((v) => ({
        valor: valueToStore(atributo, v),
        origem: ORIGEM_VALOR_ATRIBUTO_SHOPEE.requisicao,
      }));
      lidos.push({ attributeId: atributo.attributeId, valores });
    } catch (err) {
      if (!(err instanceof McpError)) throw err;
      problems.add(dito(nome, err.message));
    }
  }
  for (const id of faltam.keys())
    problems.add(
      dito(
        String(id),
        'não existe nesta categoria, ou depende de uma opção que não está escolhida.',
      ),
    );
  for (const problema of attributeProblems(arvore, lidos, enviados)) problems.add(problema);
  problems.done();
  return atributosParaGravarShopee(arvore, lidos);
}
