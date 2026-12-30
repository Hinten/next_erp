import { type ErroFichaAmazon, REGRA_FICHA_AMAZON as R } from './regras';

/**
 * How to fix each error, in Portuguese. One sentence per rule, with the rule's own numbers. Never a
 * regular expression, never a schema keyword.
 */

/** Without the list and the object: nobody types one. */
const TIPOS: ReadonlyMap<unknown, string> = new Map([
  ['string', 'um texto'],
  ['number', 'um número'],
  ['integer', 'um número inteiro'],
  ['boolean', 'sim ou não'],
  ['null', 'nada'],
]);

const FORMATOS: ReadonlyMap<unknown, string> = new Map([
  ['uri', 'Use um endereço completo, como https://exemplo.com/foto.jpg, sem espaços nem acentos.'],
  ['date', 'Use uma data que existe, no formato ano-mês-dia, como 2026-12-31.'],
  ['date-time', 'Use data e hora com fuso, como 2026-12-31T10:00:00-03:00.'],
]);

const CASAS_DECIMAIS: ReadonlyMap<unknown, string> = new Map([
  [1, 'Use um número inteiro.'],
  [0.1, 'Use no máximo 1 casa decimal.'],
  [0.01, 'Use no máximo 2 casas decimais.'],
  [0.001, 'Use no máximo 3 casas decimais.'],
]);

/** A value inside a sentence: a decimal comma, and quotes around a text. */
function escrever(valor: unknown): string {
  if (typeof valor === 'number') return String(valor).replace('.', ',');
  if (typeof valor === 'boolean') return valor ? 'sim' : 'não';
  return `«${String(valor)}»`;
}

/** `1 caractere`, `2 caracteres`. */
function contar(quantos: unknown, nome: string): string {
  return `${escrever(quantos)} ${nome}${quantos === 1 ? '' : 's'}`;
}

/** A longer list of accepted values does not fit in a sentence. */
const VALORES_NA_FRASE = 5;

/** Names the accepted values when they are few and plain. */
function escolherEntre(aceitos: readonly unknown[], nomear: (valor: unknown) => string): string {
  const simples = aceitos.every((valor) => valor !== null && typeof valor !== 'object');
  if (!simples || aceitos.length > VALORES_NA_FRASE) return 'Escolha outro.';
  return aceitos.length === 1
    ? `Escolha ${nomear(aceitos[0])}.`
    : `Escolha um destes: ${aceitos.map(nomear).join(', ')}.`;
}

/** What the screen calls things. Without it, the sentence has Amazon's own names and codes. */
export interface NomesNaFraseAmazon {
  /** A value the schema gives as an example. */
  readonly exemplo?: string | null;
  /** The label of another field: a top-level attribute, or a field of the object at `caminho`. */
  readonly tituloDe?: (nome: string) => string;
  /** The label of a value of this field's list; `null` when it has none. */
  readonly rotuloDe?: (valor: unknown) => string | null;
}

/** @param titulo the field's label. For a missing key, the label of the MISSING field. */
export function textoComoCorrigirAmazon(
  erro: ErroFichaAmazon,
  titulo: string,
  { exemplo = null, tituloDe = (nome) => nome, rotuloDe = () => null }: NomesNaFraseAmazon = {},
): string {
  const { atributo, atributos, caminho, parametros, porCausaDe, regra } = erro;
  const comRotulo = (valor: unknown): string => escrever(rotuloDe(valor) ?? valor);
  const { esperado, formato, max, min, multiplo, tipos } = parametros;
  const atual = escrever(parametros.atual);
  const naRaiz = caminho.length === 0;
  const comExemplo = (frase: string): string =>
    exemplo === null ? frase : `${frase} Exemplo: ${exemplo}`;
  const nomear = (nomes: readonly string[], entre: string): string =>
    nomes.map((nome) => `«${tituloDe(nome)}»`).join(entre);
  /** There is no value to point at on the whole draft, so the fields are named. */
  const valorNaoAceito = (): string => {
    if (!naRaiz) return comExemplo('Este valor não é aceito.');
    const campos = [...new Set([...atributos, ...porCausaDe])];
    const conferir = campos.length > 0 ? ` Confira: ${nomear(campos, ', ')}.` : '';
    return `Esta combinação de valores não é aceita.${conferir}`;
  };

  switch (regra) {
    case R.required:
      return `Preencha «${titulo}».`;
    case R.additionalProperties:
      // Under a condition, the field still exists for other drafts.
      return naRaiz && porCausaDe.length === 0
        ? 'A Amazon removeu este campo. Ele não será enviado.'
        : 'Este campo não é aceito aqui. Apague o valor.';
    case R.type: {
      const pedidos = tipos as readonly unknown[];
      const aceitos = pedidos.flatMap((tipo) => TIPOS.get(tipo) ?? []);
      if (aceitos.length > 0) return `Preencha com ${aceitos.join(' ou ')}.`;
      return pedidos.length > 0
        ? 'O valor guardado não cabe neste campo. Apague-o e preencha de novo.'
        : 'Este valor não é válido. Preencha de novo.';
    }
    case R.enum: {
      if (porCausaDe.length === 0) return 'Escolha um valor da lista.';
      // A condition made the list shorter: the value may well be in the list on the screen.
      const outros = porCausaDe.filter((nome) => nome !== atributo);
      const motivo = outros.length > 0 ? nomear(outros, ' e ') : 'o resto deste campo';
      const aceitos = escolherEntre(parametros.aceitos as readonly unknown[], comRotulo);
      return `Este valor não combina com ${motivo}. ${aceitos}`;
    }
    case R.const:
      return esperado !== null && typeof esperado === 'object'
        ? valorNaoAceito()
        : `O único valor aceito é ${esperado === null ? 'vazio' : comRotulo(esperado)}.`;
    case R.pattern:
      return comExemplo('Formato não aceito.');
    case R.format:
      return FORMATOS.get(formato) ?? comExemplo('Formato não aceito.');
    case R.minLength:
    case R.minUtf8ByteLength: {
      if (parametros.atual === 0) return `Preencha «${titulo}».`;
      const unidade = regra === R.minLength ? 'caractere' : 'byte';
      return `Escreva mais: ${atual} de no mínimo ${contar(min, unidade)}.`;
    }
    case R.maxLength:
      return `Encurte: ${atual} de ${contar(max, 'caractere')}.`;
    case R.maxUtf8ByteLength:
      return `Encurte: ${atual} de ${contar(max, 'byte')}. Letras com acento contam 2.`;
    case R.minItems:
      return `Adicione itens: ${atual} de no mínimo ${escrever(min)}.`;
    case R.maxItems:
      return max === 0
        ? `Apague «${titulo}»: este campo não é aceito aqui.`
        : `Remova itens: ${atual} de no máximo ${escrever(max)}.`;
    case R.falseSchema:
      return naRaiz ? valorNaoAceito() : `Apague «${titulo}»: este campo não é aceito aqui.`;
    case R.uniqueItems:
      return 'Há itens repetidos. Deixe só um de cada.';
    case R.maxUniqueItems:
      return max === 1
        ? 'Há mais de um item para a mesma opção. Deixe só um.'
        : `Há ${atual} itens para a mesma opção. O máximo é ${escrever(max)}.`;
    case R.minUniqueItems:
      return `A Amazon pode pedir mais itens diferentes: ${atual} de ${escrever(min)}.`;
    case R.contains:
      return 'Falta nesta lista um item com o valor exigido.';
    case R.minimum:
      return `Use ${escrever(min)} ou mais.`;
    case R.maximum:
      return `Use ${escrever(max)} ou menos.`;
    case R.exclusiveMinimum:
      return `Use um valor maior que ${escrever(min)}.`;
    case R.exclusiveMaximum:
      return `Use um valor menor que ${escrever(max)}.`;
    case R.multipleOf:
      return CASAS_DECIMAIS.get(multiplo) ?? `Use um múltiplo de ${escrever(multiplo)}.`;
    case R.anyOf:
    case R.oneOf: {
      const alternativas = parametros.alternativas as readonly (readonly string[])[] | null;
      const formatos = parametros.formatos as readonly unknown[] | null;
      // One of the formats is enough, so the first one is explained: the date, not date and hour.
      if (formatos) return FORMATOS.get(formatos[0]) ?? valorNaoAceito();
      if (!alternativas) return valorNaoAceito();
      const opcoes = [...new Set(alternativas.map((nomes) => nomear(nomes, ' e ')))];
      if (parametros.maisDeUma) return `Preencha só um destes: ${opcoes.join(' ou ')}.`;
      return `Preencha ${opcoes.length > 1 ? 'um destes: ' : ''}${opcoes.join(' ou ')}.`;
    }
    case R.not: {
      const proibidos = parametros.proibidos as readonly string[] | null;
      if (!proibidos) return valorNaoAceito();
      return proibidos.length === 1
        ? `Apague ${nomear(proibidos, '')}.`
        : `Não preencha juntos: ${nomear(proibidos, ' e ')}.`;
    }
    case R.enumDeprecated:
      return 'A Amazon vai retirar este valor da lista. Escolha outro.';
  }
}
