/**
 * Drafts for tests: seeded schemas, and values that fit them, almost fit them or do not fit at all. A
 * failure is always the same failure. Not in the barrel, and imported only by tests.
 */
import {
  CONTEXTO_FICHA_AMAZON_BR as BR,
  type NoFichaAmazon,
  type ProjecaoFichaAmazon,
  avaliarFichaAmazon,
  desenharFichaAmazon,
  projetarFichaAmazon,
  valoresConferidosAmazon,
} from './index';

export type Objeto = Record<string, unknown>;

const ESQUEMAS = 50;
const FICHAS_POR_ESQUEMA = 20;
/** A second or two each alone; a busy CI machine takes ten times that. */
export const LIMITE = { timeout: 30_000 };

/* ---------------------------------- the generator ---------------------------------- */

class Sorteio {
  constructor(private estado: number) {}
  /** mulberry32: small, seeded, and good enough to mix cases. */
  numero(): number {
    this.estado = (this.estado + 0x6d2b79f5) | 0;
    let t = Math.imul(this.estado ^ (this.estado >>> 15), 1 | this.estado);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  chance(quanto: number): boolean {
    return this.numero() < quanto;
  }
  um<T>(opcoes: readonly T[]): T {
    return opcoes[Math.floor(this.numero() * opcoes.length)] as T;
  }
  alguns<T>(opcoes: readonly T[], quanto: number): T[] {
    return opcoes.filter(() => this.chance(quanto));
  }
}

const loja = { type: 'string', enum: [BR.marketplace_id] };
const idioma = { type: 'string' };

function esquemaDeCampo(s: Sorteio, nivel: number): Objeto {
  const unit = { type: 'string', enum: ['g', 'kg'] };
  const simples: readonly (() => Objeto)[] = [
    () => ({ type: 'string', maxLength: 5 }),
    () => ({ type: 'string', enum: ['a', 'b'], enumNames: ['Á', 'B'] }),
    () => ({ type: 'string', anyOf: [{}, { enum: ['a'] }] }),
    () => ({ type: 'boolean' }),
    () => ({ type: 'number', minimum: 1 }),
    () => ({ type: 'string', format: 'date' }),
    () => ({ type: ['string', 'null'] }),
    () => ({ type: 'object', properties: { value: { type: 'number' }, unit } }),
  ];
  const compostos: readonly (() => Objeto)[] = [
    () => esquemaDeObjeto(s, nivel + 1),
    () => esquemaDeLista(s, nivel + 1),
    () => ({ type: 'array', items: { type: 'string' } }),
  ];
  const campo = s.um(nivel < 2 && s.chance(0.3) ? compostos : simples)();
  if (s.chance(0.3)) campo.hidden = true;
  return campo;
}

function esquemaDeObjeto(s: Sorteio, nivel: number): Objeto {
  const nomes = ['value', 'tipo', 'cor'].slice(0, 1 + Math.floor(s.numero() * 3));
  const properties = Object.fromEntries(nomes.map((nome) => [nome, esquemaDeCampo(s, nivel)]));
  const objeto: Objeto = { type: 'object', properties, required: s.alguns(nomes, 0.4) };
  if (s.chance(0.3)) {
    objeto.if = { required: [s.um(nomes)] };
    objeto.then = { required: [s.um(['cor', 'tipo', 'sumido'])] };
  }
  if (s.chance(0.2)) objeto.additionalProperties = false;
  return objeto;
}

function esquemaDeLista(s: Sorteio, nivel: number): Objeto {
  const items = esquemaDeObjeto(s, nivel);
  const seletores = s.alguns(['marketplace_id', 'language_tag'], 0.7);
  Object.assign(items.properties as Objeto, {
    ...(seletores.includes('marketplace_id') && { marketplace_id: loja }),
    ...(seletores.includes('language_tag') && { language_tag: idioma }),
  });
  const lista: Objeto = { type: 'array', items, minItems: 1 };
  if (seletores.length > 0 && s.chance(0.6)) {
    Object.assign(lista, { selectors: seletores, maxUniqueItems: s.um([1, 2]) });
  }
  if (s.chance(0.2)) lista.maxItems = s.um([1, 2]);
  return lista;
}

function esquemaGerado(s: Sorteio): Objeto {
  const nomes = ['a1', 'a2', 'a3', 'a4', 'a5'];
  const properties = Object.fromEntries(
    nomes.map((nome) => {
      const atributo = s.chance(0.7) ? esquemaDeLista(s, 0) : esquemaDeCampo(s, 0);
      return [nome, s.chance(0.3) ? { ...atributo, hidden: true } : atributo];
    }),
  );
  const regra = (): Objeto => ({
    if: { required: [s.um(nomes)] },
    then: s.chance(0.7)
      ? { required: [s.um([...nomes, 'extra'])] }
      : { properties: { [s.um(nomes)]: { items: { required: ['tipo'] } } } },
  });
  return {
    properties,
    required: s.alguns(nomes, 0.3),
    allOf: [regra(), regra(), regra()],
    ...(s.chance(0.2) && { anyOf: [{ required: [s.um(nomes)] }, { required: [s.um(nomes)] }] }),
  };
}

const TORTOS: readonly unknown[] = [
  'torto',
  7,
  false,
  null,
  '',
  [],
  {},
  ['x'],
  { z: 1 },
  [{ z: 1 }],
];

function valorGerado(s: Sorteio, no: NoFichaAmazon): unknown {
  if (s.chance(0.1)) return s.um(TORTOS);
  if (no.tipo === 'lista') {
    return Array.from(
      { length: Math.floor(s.numero() * 4) },
      () => valorGerado(s, no.item) ?? null,
    );
  }
  if (no.tipo === 'grupo') {
    const campos = no.campos
      .map((campo): [string, unknown] => [campo.chave ?? '', valorGerado(s, campo)])
      .filter(([, valor]) => valor !== undefined && s.chance(0.7));
    const seletores = no.automaticos.filter(() => s.chance(0.8));
    return {
      ...Object.fromEntries(campos),
      ...Object.fromEntries(seletores),
      ...(s.chance(0.2) && { language_tag: 'en_US' }),
      ...(s.chance(0.1) && { velha: s.um(TORTOS) }),
    };
  }
  switch (no.controle.tipo) {
    case 'sim-nao':
      return s.chance(0.5);
    case 'numero':
      return s.um([0, 1, 2.5]);
    case 'data':
      return s.um(['2026-01-31', '2026-02-30']);
    case 'json':
      return s.um([undefined, 'x', { a: 1 }]);
    case 'texto':
    case 'lista':
    case 'texto-com-sugestoes':
    case 'numero-unidade':
      return s.um(['a', 'b', 'longo demais']);
  }
}

export interface Caso {
  readonly esquema: Objeto;
  readonly projecao: ProjecaoFichaAmazon;
  readonly valores: Readonly<Objeto>;
  readonly sorteio: Sorteio;
  readonly nome: string;
}

function congelar<T>(valor: T): T {
  if (typeof valor === 'object' && valor !== null) Object.values(valor).forEach(congelar);
  return Object.freeze(valor);
}

export function* casos(): Generator<Caso> {
  for (let semente = 0; semente < ESQUEMAS; semente += 1) {
    const sorteio = new Sorteio(semente);
    const esquema = esquemaGerado(sorteio);
    const projecao = projetarFichaAmazon(esquema, [], BR);
    for (let i = 0; i < FICHAS_POR_ESQUEMA; i += 1) {
      const valores: Objeto = {};
      for (const [nome, no] of projecao.atributos) {
        const valor = sorteio.chance(0.6) ? valorGerado(sorteio, no) : undefined;
        if (valor !== undefined && valor !== null) valores[nome] = valor;
      }
      if (sorteio.chance(0.1)) valores.velho = sorteio.um(['x', [1], { a: 1 }]);
      yield { esquema, projecao, valores: congelar(valores), sorteio, nome: `${semente}/${i}` };
    }
  }
}

export function desenhar({ esquema, projecao }: Caso, valores: Readonly<Objeto>) {
  const conferidos = valoresConferidosAmazon(projecao, valores, {});
  const avaliacao = avaliarFichaAmazon(esquema, conferidos);
  const ficha = { valores, ilegiveis: [] };
  const comProblema = new Set<string>();
  const secoes = desenharFichaAmazon({
    ...{ projecao, ficha, avaliacao, comProblema },
    calculados: {},
    aoVivo: null,
  });
  const atributos = new Map(
    secoes.flatMap((secao) => secao.atributos).map((dele) => [dele.atributo, dele]),
  );
  return { avaliacao, atributos };
}
