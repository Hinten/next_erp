/**
 * "Nothing required is left out", on generated schemas: every key the validator finds missing has a
 * node in the form, or is inside a JSON box. The schemas mix conditions, references that lead back,
 * parts of parts and malformed keywords. Seeded, so a failure is always the same failure.
 */
import { describe, expect, it } from 'vitest';
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type NoFichaAmazon,
  type ProjecaoFichaAmazon,
  projetarFichaAmazon,
} from './index';
import { percorrerFichaAmazon } from './validar';

type Objeto = Record<string, unknown>;

const ESQUEMAS = 600;
const FICHAS_POR_ESQUEMA = 4;
const NOMES = ['a', 'b', 'c', 'value', 'marketplace_id', 'constructor'];
const DEFINICOES = ['d0', 'd1', 'd2', 'd3'];

let estado = 20261222;
/** mulberry32: small, seeded, and good enough to mix cases. */
function numero(): number {
  estado = (estado + 0x6d2b79f5) | 0;
  let t = Math.imul(estado ^ (estado >>> 15), 1 | estado);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const chance = (quanto: number): boolean => numero() < quanto;
const um = <T>(opcoes: readonly T[]): T => opcoes[Math.floor(numero() * opcoes.length)] as T;
const nomes = (): string[] => (chance(0.5) ? [um(NOMES)] : [um(NOMES), um(NOMES)]);
const referencia = (): Objeto => ({ $ref: `#/$defs/${um(DEFINICOES)}` });

function esquemaGerado(nivel: number): Objeto {
  if (nivel === 0) {
    const pontas = [{ type: 'string' }, { type: 'number' }, {}, { type: 'object' }, referencia()];
    return um([...pontas, { required: nomes() }, { type: 'object', required: nomes() }]);
  }
  const dentro = (): Objeto => esquemaGerado(nivel - 1);
  const tipo = um(['object', 'object', 'array', 'string', undefined]);
  return {
    ...(tipo && { type: tipo }),
    ...(tipo !== 'string' && { properties: { [um(NOMES)]: dentro(), [um(NOMES)]: dentro() } }),
    ...(tipo === 'array' && { items: chance(0.05) ? [dentro()] : dentro() }),
    ...(tipo === 'array' && chance(0.3) && { contains: chance(0.05) ? 3 : dentro() }),
    ...(chance(0.4) && { required: chance(0.05) ? 'a' : nomes() }),
    ...(chance(0.15) && referencia()),
    ...(chance(0.2) && { allOf: chance(0.05) ? {} : [dentro(), dentro()] }),
    ...(chance(0.25) && { if: um([{}, false, { required: nomes() }]), then: dentro() }),
    ...(chance(0.1) && { else: dentro() }),
    ...(chance(0.1) && { [um(['anyOf', 'oneOf'])]: [{ required: nomes() }, dentro()] }),
    ...(chance(0.05) && { not: { required: nomes() } }),
    ...(chance(0.02) && { $id: 'https://exemplo.com/outro' }),
  };
}

/** A value of the shape the form says, with some fields left out and some values of other shapes. */
function valorDe(no: NoFichaAmazon): unknown {
  if (chance(0.05)) return um(['a', 1, {}, [{}], { a: 'a' }]);
  if (no.tipo === 'lista') return [valorDe(no.item)];
  if (no.tipo === 'grupo') {
    const campos = no.campos.filter(() => chance(0.6));
    return Object.fromEntries(campos.map((campo) => [campo.chave, valorDe(campo)]));
  }
  if (no.controle.tipo === 'json') return um(['a', { a: 'a' }, { value: { b: 'a' } }]);
  return no.controle.tipo === 'numero' ? 1 : 'a';
}

/** Is the key in the form? `null` = the value has another shape there, so no field stands for it. */
function temLugar(
  { atributos }: ProjecaoFichaAmazon,
  caminho: readonly (string | number)[],
  chave: string,
): boolean | null {
  const [atributo, ...passos] = caminho;
  if (atributo === undefined) return atributos.has(chave);
  let no = atributos.get(String(atributo));
  for (const passo of passos) {
    if (no?.tipo === 'lista' && typeof passo === 'number') no = no.item;
    else if (no?.tipo === 'grupo') no = no.campos.find((campo) => campo.chave === passo);
    else break;
  }
  if (no?.tipo === 'folha' && no.controle.tipo === 'json') return true;
  if (no?.tipo !== 'grupo') return null;
  const nossos = no.automaticos.map(([nome]): string => nome);
  return nossos.includes(chave) || no.campos.some((campo) => campo.chave === chave);
}

describe('nothing required is left out, on generated schemas', () => {
  // Well under a second alone; a busy CI machine takes ten times that.
  it(`every missing key has a place, in ${ESQUEMAS} schemas`, { timeout: 30_000 }, () => {
    const perdidos: string[] = [];
    let conferidos = 0;
    for (let i = 0; i < ESQUEMAS; i += 1) {
      const $defs = Object.fromEntries(DEFINICOES.map((nome) => [nome, esquemaGerado(2)]));
      const esquema = { ...esquemaGerado(3), type: 'object', $defs };
      const projecao = projetarFichaAmazon(esquema, [], BR);
      const nasSecoes = projecao.secoes.flatMap((secao) => secao.atributos);
      expect([...nasSecoes].sort()).toEqual([...projecao.atributos.keys()].sort());

      for (let j = 0; j < FICHAS_POR_ESQUEMA; j += 1) {
        const preenchidos = [...projecao.atributos].filter(() => chance(0.7));
        const valores = Object.fromEntries(preenchidos.map(([nome, no]) => [nome, valorDe(no)]));
        const { erros } = percorrerFichaAmazon(esquema, valores, false);
        for (const { regra, caminho, parametros } of erros) {
          if (regra !== 'required') continue;
          const lugar = temLugar(projecao, caminho, String(parametros.faltando));
          if (lugar !== null) conferidos += 1;
          if (lugar === false) perdidos.push(JSON.stringify({ esquema, valores, caminho }));
        }
      }
    }
    expect(perdidos.sort((a, b) => a.length - b.length).slice(0, 2)).toEqual([]);
    expect(conferidos).toBeGreaterThan(2000);
  });
});
