import {
  type CalculadosFichaAmazon,
  calculoDoAtributoAmazon,
  valorCalculadoAmazon,
} from './calculados';
import { type ObjetoJson, ehObjetoJson, jsonCanonico, lerPropria } from './jsonCanonico';
import {
  type NoFichaAmazon,
  type NoGrupoAmazon,
  type ProjecaoFichaAmazon,
  noNoCaminhoAmazon,
} from './projecao';
import type { CaminhoFichaAmazon } from './regras';

/**
 * Changing one field of a draft, and nothing else. Values are never mutated: only the objects and
 * the lists on the way to the field are copied, and a write that changes nothing gives back the
 * very same value.
 *
 * ## What is kept
 *
 * Whatever the form does not edit stays as it was: the rows of another language, store or currency,
 * the keys the schema does not describe, and the order of everything.
 *
 * ## What is empty
 *
 * One rule for the screen, the check and the send ({@link vazioFichaAmazon}). A row with only the
 * selectors the ERP filled in is empty, and so is a unit with no number. The validator would take
 * both as an answer.
 *
 * ## Clearing climbs
 *
 * A row, an object or a list left empty by a clear is removed too, up to the attribute. Left behind,
 * a `[]` or a `{}` would be an error about something the person just cleared.
 */

/** Is this object ours? One of another language, store or currency is kept, never edited. */
export function ehNossoAmazon(no: NoFichaAmazon, valor: unknown): boolean {
  if (no.tipo !== 'grupo') return true;
  return no.automaticos.every(([nome, nosso]) => {
    const atual = lerPropria(valor, nome) ?? null;
    return atual === null || atual === nosso;
  });
}

function campoDe(grupo: NoGrupoAmazon, chave: string): NoFichaAmazon | undefined {
  return grupo.campos.find((campo) => campo.chave === chave);
}

function ehAutomatico(grupo: NoGrupoAmazon, chave: string): boolean {
  return grupo.automaticos.some(([nome]) => nome === chave);
}

/** The keys of an object that its schema does not describe. */
export function chavesDesconhecidasAmazon(
  grupo: NoGrupoAmazon,
  valor: ObjetoJson,
): readonly string[] {
  return Object.keys(valor).filter(
    (chave) => valor[chave] !== undefined && !campoDe(grupo, chave) && !ehAutomatico(grupo, chave),
  );
}

/** Nothing a person filled in. `false` and `0` are answers. */
export function vazioFichaAmazon(no: NoFichaAmazon, valor: unknown): boolean {
  if (valor === undefined || valor === null) return true;
  if (typeof valor === 'string') return valor.trim() === '';
  if (Array.isArray(valor)) {
    if (no.tipo !== 'lista') return valor.length === 0;
    return valor.every((item) => vazioFichaAmazon(no.item, item));
  }
  if (!ehObjetoJson(valor)) return false;
  if (no.tipo !== 'grupo') return Object.values(valor).every((campo) => campo === undefined);
  if (!ehNossoAmazon(no, valor) || chavesDesconhecidasAmazon(no, valor).length > 0) return false;
  return no.campos.every((campo) => {
    // The unit alone says nothing.
    if (no.controle && campo.chave === 'unit') return true;
    return vazioFichaAmazon(campo, lerPropria(valor, campo.chave ?? ''));
  });
}

/** A copy with one key changed; `undefined` removes it. `[chave]:` makes an own key, `__proto__` too. */
function comChave(objeto: ObjetoJson, chave: string, valor: unknown): ObjetoJson {
  if (valor !== undefined) return { ...objeto, [chave]: valor };
  return Object.fromEntries(Object.entries(objeto).filter(([nome]) => nome !== chave));
}

/** This object with the selectors it declares and does not have. One already there never changes. */
function comOsSeletores(grupo: NoGrupoAmazon, objeto: ObjetoJson): ObjetoJson {
  const faltam = grupo.automaticos.filter(([nome]) => (lerPropria(objeto, nome) ?? null) === null);
  return faltam.length === 0 ? objeto : { ...objeto, ...Object.fromEntries(faltam) };
}

/**
 * The same at every depth, in what is ours, and without the empty fields. A blank row stays, as an
 * object with its selectors, so the rows after it keep their number. Only a schema that asks for
 * something in a row makes the check complain about it.
 */
function completar(no: NoFichaAmazon, valor: unknown): unknown {
  if (no.tipo === 'lista' && Array.isArray(valor)) {
    const itens = valor.map((item: unknown) => completar(no.item, item));
    return itens.some((item, i) => item !== valor[i]) ? itens : valor;
  }
  const guardado = valor ?? {};
  if (no.tipo !== 'grupo' || !ehObjetoJson(guardado) || !ehNossoAmazon(no, guardado)) return valor;
  let objeto = guardado;
  for (const campo of no.campos) {
    const chave = campo.chave ?? '';
    const antes = lerPropria(guardado, chave);
    const depois = vazioFichaAmazon(campo, antes) ? undefined : completar(campo, antes);
    if (depois !== antes) objeto = comChave(objeto, chave, depois);
  }
  return comOsSeletores(no, objeto);
}

/** How to send a value of this attribute; `null` = the type does not have it, or refuses any value. */
export function noDoEnvioAmazon(
  projecao: ProjecaoFichaAmazon,
  atributo: string,
): NoFichaAmazon | null {
  const no = projecao.atributos.get(atributo);
  return !no || (no.tipo === 'folha' && no.semSaida) ? null : no;
}

/**
 * What the validator and the send get: the draft without the empty attributes and fields, without the
 * attributes this product type does not have, with the computed values and with every selector filled
 * in. Two things stay: a blank row beside a filled one, and an unknown key INSIDE an attribute. The
 * stored draft is not touched.
 *
 * A typed value under a computed name is dropped: the computed one is the only one ever sent. A
 * computed value the product type does not have is left out too, with no error: the caller that needs
 * it there (a child needs its parent) must look.
 */
export function valoresConferidosAmazon(
  projecao: ProjecaoFichaAmazon,
  valores: Readonly<Record<string, unknown>>,
  calculados: CalculadosFichaAmazon,
): Readonly<Record<string, unknown>> {
  const conferidos: [string, unknown][] = [];
  for (const [atributo, valor] of Object.entries(valores)) {
    const no = noDoEnvioAmazon(projecao, atributo);
    if (!no || calculoDoAtributoAmazon(atributo) !== null || vazioFichaAmazon(no, valor)) continue;
    conferidos.push([atributo, completar(no, valor)]);
  }
  for (const atributo of Object.keys(calculados)) {
    const valor = valorCalculadoAmazon(calculados, atributo);
    if (valor === undefined || !noDoEnvioAmazon(projecao, atributo)) continue;
    conferidos.push([atributo, valor]);
  }
  return Object.fromEntries(conferidos);
}

/** Takes the row itself away, whatever it holds. */
const TIRAR = Symbol('tirar');

/** An object of ours whose number and unit are one control. */
function ehNumeroComUnidade(no: NoFichaAmazon, valor: unknown): valor is ObjetoJson {
  const temControle = no.tipo === 'grupo' && no.controle !== null;
  return temControle && ehObjetoJson(valor) && ehNossoAmazon(no, valor);
}

/** What one control edits: of a number with a unit, only the two; else the whole value. */
export function parteDoCampoAmazon(no: NoFichaAmazon, valor: unknown): unknown {
  if (!ehNumeroComUnidade(no, valor)) return valor;
  const { value, unit } = valor;
  return value === undefined && unit === undefined ? undefined : { value, unit };
}

/** Can one control show the number of this object? Else the number and the unit are two fields. */
export function cabeNoControleAmazon(valor: unknown): boolean {
  const numero = lerPropria(valor, 'value') ?? null;
  return numero === null || typeof numero === 'number';
}

/** The same value for a person. A value with no JSON text (`NaN`) is equal to nothing. */
function iguais(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  const texto = jsonCanonico(a);
  return texto !== null && texto === jsonCanonico(b);
}

/** The value at the end of the way; `null` when the way does not fit the stored value. */
function seguir(valor: unknown, passos: CaminhoFichaAmazon): { readonly valor: unknown } | null {
  let atual = valor;
  for (const passo of passos) {
    if (typeof passo === 'number' && !(Number.isInteger(passo) && passo >= 0)) return null;
    if (atual === undefined || atual === null) {
      // Nothing there yet: a new list starts at its first row.
      if (typeof passo === 'number' && passo > 0) return null;
      atual = undefined;
    } else if (typeof passo === 'number') {
      if (!Array.isArray(atual) || passo > atual.length) return null;
      atual = atual[passo];
    } else {
      if (!ehObjetoJson(atual)) return null;
      atual = lerPropria(atual, passo);
    }
  }
  return { valor: atual };
}

function escrever(
  no: NoFichaAmazon,
  atual: unknown,
  [passo, ...resto]: CaminhoFichaAmazon,
  novo: unknown,
): unknown {
  if (passo === undefined) return trocar(no, atual, novo);
  if (no.tipo === 'lista') {
    const itens: readonly unknown[] = Array.isArray(atual) ? atual : [];
    const indice = Number(passo);
    const item = escrever(no.item, itens[indice], resto, novo);
    const antes = itens.slice(0, indice);
    const depois = itens.slice(indice + 1);
    if (item !== undefined) return [...antes, item, ...depois];
    return semVazio(no, [...antes, ...depois]);
  }
  if (no.tipo !== 'grupo') return atual;
  const objeto = ehObjetoJson(atual) ? atual : {};
  const chave = String(passo);
  const campo = campoDe(no, chave);
  // A key the schema does not describe can only be cleared.
  const filho = campo && escrever(campo, lerPropria(objeto, chave), resto, novo);
  return semVazio(no, comOsSeletores(no, comChave(objeto, chave, filho)));
}

function semVazio(no: NoFichaAmazon, valor: unknown): unknown {
  return vazioFichaAmazon(no, valor) ? undefined : valor;
}

function trocar(no: NoFichaAmazon, atual: unknown, novo: unknown): unknown {
  if (novo === TIRAR) return undefined;
  const juntos = no.tipo === 'grupo' && ehNumeroComUnidade(no, atual);
  if (!juntos || (novo !== undefined && !ehObjetoJson(novo))) {
    return semVazio(no, completar(no, novo));
  }
  const { value, unit } = novo ?? {};
  const objeto = comChave(comChave(atual, 'value', value), 'unit', unit);
  return semVazio(no, comOsSeletores(no, objeto));
}

/**
 * The whole attribute after one field changed. `caminho[0]` is the attribute, `valorDoAtributo` its
 * value now, and an index one past the last row adds a row. `novo: undefined`, or anything empty,
 * clears the field. The answer `undefined` = nothing is left: store no value.
 *
 * A path the form does not know changes nothing, except that a key or an attribute the schema does not
 * describe can be cleared: that is how a `removido` field is discarded.
 */
export function comValorDoCampoAmazon(
  projecao: ProjecaoFichaAmazon,
  valorDoAtributo: unknown,
  caminho: CaminhoFichaAmazon,
  novo: unknown,
): unknown {
  const [atributo, ...passos] = caminho;
  // The path of an error about the whole draft.
  if (atributo === undefined) return valorDoAtributo;
  const raiz = projecao.atributos.get(String(atributo));
  const lugar = seguir(valorDoAtributo, passos);
  if (!raiz && passos.length === 0 && novo === undefined) return undefined;
  if (!raiz || !lugar) return valorDoAtributo;
  const no = noNoCaminhoAmazon(projecao, caminho);
  if (!no) {
    const pai = noNoCaminhoAmazon(projecao, caminho.slice(0, -1));
    const chave = caminho.at(-1);
    const podeLimpar =
      novo === undefined &&
      lugar.valor !== undefined &&
      pai?.tipo === 'grupo' &&
      typeof chave === 'string' &&
      !ehAutomatico(pai, chave);
    return podeLimpar ? escrever(raiz, valorDoAtributo, passos, undefined) : valorDoAtributo;
  }
  const atual = parteDoCampoAmazon(no, lugar.valor);
  if (iguais(parteDoCampoAmazon(no, novo), atual)) return valorDoAtributo;
  const limpo = vazioFichaAmazon(no, novo) ? undefined : novo;
  if (limpo === undefined && atual === undefined) return valorDoAtributo;
  return escrever(raiz, valorDoAtributo, passos, limpo);
}

/** The whole attribute without one row, drawn or kept. `undefined` = nothing is left. */
export function semItemAmazon(
  projecao: ProjecaoFichaAmazon,
  valorDoAtributo: unknown,
  caminho: CaminhoFichaAmazon,
): unknown {
  const [atributo, ...passos] = caminho;
  const raiz = projecao.atributos.get(String(atributo));
  const no = noNoCaminhoAmazon(projecao, caminho);
  const ehLinha = typeof passos.at(-1) === 'number';
  const existe = seguir(valorDoAtributo, passos)?.valor !== undefined;
  if (!raiz || !no || !ehLinha || !existe) return valorDoAtributo;
  return escrever(raiz, valorDoAtributo, passos, TIRAR);
}
