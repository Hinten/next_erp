import type { FieldValues, UseFormReturn } from 'react-hook-form';
import {
  produtoPageBaseSchema,
  produtoPageIssues,
  type ProdutoAssistenteRequest,
  type ProdutoAssistenteResponse,
} from '@delfrance/schemas';
import { stripKitForSave } from '../kitDraft';

export { valuesEqual as valorDoRascunhoIgual } from '@delfrance/core/equality';

type Sugestao = ProdutoAssistenteResponse['sugestoes'][number];

export const CAMPOS_ASSISTENTE = {
  nome: { campo: 'nome', rotulo: 'Nome' },
  descricao: { campo: 'extraData.descricao', rotulo: 'Descrição' },
  marca: { campo: 'extraData.marca', rotulo: 'Marca' },
  metaDescricao: { campo: 'extraData.metaDescricao', rotulo: 'Meta descrição' },
  keyWords: { campo: 'extraData.keyWords', rotulo: 'Palavras-chave' },
  categoriaProdutoOuterRef: { campo: 'categoriaProdutoOuterRef', rotulo: 'Categoria' },
  pesoLiquidoKg: { campo: 'pesoLiquidoKg', rotulo: 'Peso líquido (kg)' },
  pesoBrutoKg: { campo: 'pesoBrutoKg', rotulo: 'Peso bruto (kg)' },
  alturaCm: { campo: 'alturaCm', rotulo: 'Altura (cm)' },
  larguraCm: { campo: 'larguraCm', rotulo: 'Largura (cm)' },
  profundidadeCm: { campo: 'profundidadeCm', rotulo: 'Profundidade (cm)' },
} as const;

function texto(valor: unknown): string | null {
  return typeof valor === 'string' ? valor : null;
}

function numero(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isFinite(valor) ? valor : null;
}

function total(valor: unknown): number {
  return valor !== null && typeof valor === 'object' ? Object.keys(valor).length : 0;
}

export function projetarCadastro(
  form: UseFormReturn<FieldValues>,
): ProdutoAssistenteRequest['cadastro'] {
  const ler = (campo: string): unknown => form.getValues(campo);
  const palavras = ler('extraData.keyWords');
  return {
    nome: texto(ler('nome')),
    descricao: texto(ler('extraData.descricao')),
    marca: texto(ler('extraData.marca')),
    metaDescricao: texto(ler('extraData.metaDescricao')),
    keyWords: Array.isArray(palavras)
      ? palavras.filter((palavra): palavra is string => typeof palavra === 'string')
      : null,
    dados: {
      categoriaProdutoOuterRef: texto(ler('categoriaProdutoOuterRef')),
      'SKU informado': Boolean(ler('sku')),
      'GTIN informado': Boolean(ler('gtin')),
      'Regras fiscais informadas': total(ler('impostos')),
      'Possui custo positivo': (numero(ler('custo')) ?? 0) > 0,
      'É kit': ler('ehKit') === true,
      'Componentes do kit cadastrados': total(ler('componentesKit')),
      'Itens por kit': numero(ler('extraData.itensNoKit')),
      'Opções de variação selecionadas': total(ler('variacoesUid')),
      'Fotos cadastradas': total(ler('fotos')),
      'Listas com preço': total(ler('precos')),
      pesoLiquidoKg: numero(ler('pesoLiquidoKg')),
      pesoBrutoKg: numero(ler('pesoBrutoKg')),
      alturaCm: numero(ler('alturaCm')),
      larguraCm: numero(ler('larguraCm')),
      profundidadeCm: numero(ler('profundidadeCm')),
    },
  };
}

export interface MudancaRascunho {
  campo: string;
  rotulo: string;
  anterior: unknown;
  proposto: unknown;
}

/** Run the same product validation used by the editor for values already loaded. */
export function validarRascunho(valores: FieldValues, produtoId: string | null): string[] {
  const precos = objetoDoFormulario(valores.precos)
    ? Object.fromEntries(
        Object.entries(valores.precos).flatMap(([id, entrada]) =>
          objetoDoFormulario(entrada) && !entrada._delete ? [[id, { valor: entrada.valor }]] : [],
        ),
      )
    : null;
  const rascunho = {
    ...valores,
    id: produtoId,
    precos,
    componentesKit: stripKitForSave(valores.componentesKit),
  };
  const resultado = produtoPageBaseSchema.safeParse(rascunho);
  const erros = resultado.success
    ? produtoPageIssues(resultado.data)
    : resultado.error.issues.map(({ path, message }) => ({ path: path.join('.'), message }));
  const campos = Object.values(CAMPOS_ASSISTENTE);
  return erros.slice(0, 12).map(({ path, message }) => {
    const rotulo = campos.find(({ campo }) => campo === path)?.rotulo;
    return rotulo ? `${rotulo}. ${message}` : message;
  });
}

function objetoDoFormulario(valor: unknown): valor is Record<string, unknown> {
  return (
    valor !== null && typeof valor === 'object' && Object.getPrototypeOf(valor) === Object.prototype
  );
}

export function mudancaDaSugestao(
  sugestao: Sugestao,
  base: ReadonlyMap<string, unknown>,
): MudancaRascunho {
  const destino = CAMPOS_ASSISTENTE[sugestao.campo];
  return { ...destino, anterior: base.get(destino.campo), proposto: sugestao.valor };
}

function partesDoCampo(campo: string): [raiz: string, folha?: string] {
  const separador = campo.indexOf('.');
  return separador < 0 ? [campo] : [campo.slice(0, separador), campo.slice(separador + 1)];
}

export function lerDoRascunho(form: UseFormReturn<FieldValues>, campo: string): unknown {
  const [raiz, folha] = partesDoCampo(campo);
  const atual: unknown = form.getValues(raiz);
  if (!folha) return atual;
  return objetoDoFormulario(atual) && Object.hasOwn(atual, folha) ? atual[folha] : undefined;
}

/** Update a leaf through its registered top-level Controller. */
export function gravarNoRascunho(form: UseFormReturn<FieldValues>, campo: string, valor: unknown) {
  const [raiz, folha] = partesDoCampo(campo);
  if (!folha) {
    form.setValue(raiz, valor, { shouldDirty: true, shouldValidate: true });
    return;
  }
  const atual: unknown = form.getValues(raiz);
  const proximo = objetoDoFormulario(atual) ? { ...atual } : {};
  if (valor === undefined) Reflect.deleteProperty(proximo, folha);
  else
    Object.defineProperty(proximo, folha, {
      value: valor,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  form.setValue(raiz, Object.keys(proximo).length > 0 ? proximo : null, {
    shouldDirty: true,
    shouldValidate: true,
  });
}
