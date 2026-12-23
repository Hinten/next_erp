import { jsonCanonico, jsonNaLista } from './jsonCanonico';
import type { OpcoesFichaAmazon } from './projecao';

export interface OpcaoFichaAmazon {
  /** One text per value: the number `1` and the text `1` are two options. */
  readonly chave: string;
  readonly valor: unknown;
  readonly rotulo: string;
  /** It will leave Amazon's list. */
  readonly antiga: boolean;
  /** The current value, which Amazon's list does not have. */
  readonly foraDaLista: boolean;
}

function semValor(valor: unknown): boolean {
  return (
    valor === undefined || valor === null || (typeof valor === 'string' && valor.trim() === '')
  );
}

function chaveDe(valor: unknown): string {
  // `String(valor)` would run a `toString` stored in the value itself.
  return jsonCanonico(valor) ?? Object.prototype.toString.call(valor);
}

function rotuloDe({ valores, rotulos }: OpcoesFichaAmazon, indice: number): string {
  const rotulo = rotulos?.[indice]?.trim() ? rotulos[indice] : undefined;
  const valor = valores[indice];
  return rotulo ?? (typeof valor === 'string' ? valor : chaveDe(valor));
}

/**
 * What a list shows for a field that holds `atual`. An old option is offered only to the field that
 * has it. A current value out of the list is shown too: hidden, it would look like an empty field.
 * No `chave` is there twice, even when Amazon lists a value twice.
 */
export function opcoesDaFichaAmazon(
  opcoes: OpcoesFichaAmazon,
  atual: unknown,
): readonly OpcaoFichaAmazon[] {
  const chaveAtual = semValor(atual) ? null : chaveDe(atual);
  const lista = new Map<string, OpcaoFichaAmazon>();
  for (const [i, valor] of opcoes.valores.entries()) {
    const chave = chaveDe(valor);
    if (lista.has(chave)) continue;
    const antiga = jsonNaLista(valor, opcoes.antigos) === true;
    lista.set(chave, { chave, valor, rotulo: rotuloDe(opcoes, i), antiga, foraDaLista: false });
  }
  const visiveis = [...lista.values()].filter((o) => !o.antiga || o.chave === chaveAtual);
  if (chaveAtual === null || lista.has(chaveAtual)) return visiveis;
  const rotulo = typeof atual === 'string' ? atual : chaveAtual;
  const antiga = jsonNaLista(atual, opcoes.antigos) === true;
  return [...visiveis, { chave: chaveAtual, valor: atual, rotulo, antiga, foraDaLista: true }];
}

/**
 * The value behind an exact label (`Azul`, never `azul`). `null` when no current option has it, or
 * when two different ones do: a guess would fill in the wrong value in silence.
 */
export function valorDoRotuloAmazon(
  opcoes: OpcoesFichaAmazon,
  rotulo: string,
): { readonly valor: unknown } | null {
  const [opcao, outra] = opcoesDaFichaAmazon(opcoes, undefined).filter(
    (candidata) => candidata.rotulo === rotulo,
  );
  return opcao && !outra ? { valor: opcao.valor } : null;
}
