import { z } from 'zod';
import type { GrupoDefinicaoAmazon } from '../definicaoAmazon';
import type { ContextoFichaAmazon, SeletorAutomaticoAmazon } from './contexto';
import {
  type LugarNoEsquema,
  descerNoEsquema,
  ehEsquema,
  ehOutroDocumento,
  palavraDoEsquema,
  resolverRef,
  subEsquemas,
} from './esquema';
import {
  type ObjetoJson,
  PROFUNDIDADE_MAXIMA,
  ehObjetoJson,
  jsonCanonico,
  jsonNaLista,
  lerPropria,
} from './jsonCanonico';
import { seletoresDe, valoresAntigos } from './palavrasAmazon';
import {
  ehContagem,
  ehListaComItens,
  ehListaDeTextos,
  ehNumero,
  ehPositivo,
} from './palavrasPadrao';
import type { CaminhoFichaAmazon } from './regras';

/**
 * A product type schema as a form: sections, attributes, fields and one control per field. It reads
 * no value, so it is made once per schema. Keep it by the whole answer of the definition service,
 * never by the schema's checksum alone: Amazon can send other groups with the same schema.
 *
 * ## Nothing required is left out
 *
 * A form that skips what it cannot draw hides a field Amazon will ask for. So every attribute of the
 * schema has a node, and so has every name some `required` asks for, also with no schema of its own
 * (`sem-esquema`). A shape no control fits becomes a JSON box over the smallest part that has the
 * problem, with the reason: the fields around it keep their controls.
 *
 * ## One value, several schemas
 *
 * The node, the target of its `$ref` and the parts of its `allOf` all describe the same value, and
 * the validator applies them together. They are read here as LAYERS, the nearest first, and never
 * merged into one object: a `title` of a shared definition would hide the attribute's own.
 * - a text (`title`, `description`...) or `hidden`: the nearest layer that has one;
 * - a limit: the strictest (for `multipleOf`, the largest);
 * - `editable`: one `false` is enough, for all that is inside it too;
 * - `enum` and `const`: what all of them accept; `properties` and `required`: the union.
 *
 * `then`, `else` and the branches of `anyOf` and `oneOf` may not apply, and `contains` speaks of
 * one item of a list, never of each. Only the NAMES they require are taken, and the validator
 * applies them to the real values. The one exception is a choice that has a control of its own: a
 * list with free text, and a date with or without a time.
 *
 * An information keyword of the wrong type (`title: 3`) counts as absent: nobody validates those.
 */

/** Why a part of the form is a JSON box. */
export const motivoJsonFichaAmazonSchema = z.enum([
  /** Asked for by a `required`; no schema that always applies describes it. */
  'sem-esquema',
  'sem-tipo',
  'varios-tipos',
  /** An `anyOf` or a `oneOf` that is not a list with free text, nor a date. */
  'alternativas',
  /** An object with nothing a person can fill in. */
  'sem-propriedades',
  /** A list that does not say what its items are. */
  'itens',
  /** A `$ref` that leads nowhere, or another document. */
  'referencia',
  'ciclo',
  'profundo',
  /** The schema is too large. */
  'limite',
  /** A stored key its object does not describe. */
  'chave-desconhecida',
  /** A stored value of another shape. */
  'valor-nao-encaixa',
]);
export type MotivoJsonFichaAmazon = z.infer<typeof motivoJsonFichaAmazonSchema>;

/** Named members of {@link motivoJsonFichaAmazonSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_JSON_FICHA_AMAZON = {
  semEsquema: 'sem-esquema',
  semTipo: 'sem-tipo',
  variosTipos: 'varios-tipos',
  alternativas: 'alternativas',
  semPropriedades: 'sem-propriedades',
  itens: 'itens',
  referencia: 'referencia',
  ciclo: 'ciclo',
  profundo: 'profundo',
  limite: 'limite',
  chaveDesconhecida: 'chave-desconhecida',
  valorNaoEncaixa: 'valor-nao-encaixa',
} as const satisfies Record<string, MotivoJsonFichaAmazon>;

const M = MOTIVO_JSON_FICHA_AMAZON;

/** The accepted values of a list. Read it through `opcoesDaFichaAmazon`. */
export interface OpcoesFichaAmazon {
  /** In Amazon's order. */
  readonly valores: readonly unknown[];
  /** One label per value; `null` when Amazon gives none, or not one for each. */
  readonly rotulos: readonly string[] | null;
  /** Values that still pass and will leave the list. */
  readonly antigos: readonly unknown[];
}

/** `exclusiveMinimum` and `exclusiveMaximum` are not here: only the validator applies them. */
export interface NumeroFichaAmazon {
  readonly inteiro: boolean;
  readonly minimo: number | null;
  readonly maximo: number | null;
  /** The value must be a multiple of it. */
  readonly passo: number | null;
}

interface LimitesDeTexto {
  readonly maxCaracteres: number | null;
  readonly maxBytes: number | null;
}

export type ControleFichaAmazon =
  | ({ readonly tipo: 'texto'; readonly formato: string | null } & LimitesDeTexto)
  /** A list that also takes any other text. The limits are of that text: an option may be longer. */
  | ({ readonly tipo: 'texto-com-sugestoes'; readonly opcoes: OpcoesFichaAmazon } & LimitesDeTexto)
  | { readonly tipo: 'lista'; readonly opcoes: OpcoesFichaAmazon }
  /** Three states: yes, no, not answered. */
  | { readonly tipo: 'sim-nao' }
  | ({ readonly tipo: 'numero' } & NumeroFichaAmazon)
  /** One control for the `value` and the `unit` of an object. */
  | {
      readonly tipo: 'numero-unidade';
      readonly numero: NumeroFichaAmazon;
      readonly unidades: OpcoesFichaAmazon;
    }
  | { readonly tipo: 'data' }
  | { readonly tipo: 'json'; readonly motivo: MotivoJsonFichaAmazon };

interface NoBase {
  /** Its key in the parent object; `null` for the item of a list. */
  readonly chave: string | null;
  readonly titulo: string;
  readonly ajuda: string | null;
  readonly exemplos: readonly string[];
  /** Amazon suggests not to show it. Here, or in something that holds it. */
  readonly oculto: boolean;
  /** `editable: false`: Amazon refuses a change of the value. Here, or in something that holds it. */
  readonly travaDepoisDeCriado: boolean;
  /** Always required, once the object that holds it has a value. */
  readonly exigidoPeloPai: boolean;
}

export interface NoFolhaAmazon extends NoBase {
  readonly tipo: 'folha';
  readonly controle: ControleFichaAmazon;
  /** `sem-esquema` in an object that refuses unknown keys: no value can be right. */
  readonly semSaida: boolean;
}

export interface NoGrupoAmazon extends NoBase {
  readonly tipo: 'grupo';
  readonly campos: readonly NoFichaAmazon[];
  /** The selectors this object declares and the ERP fills in, with their values. */
  readonly automaticos: readonly (readonly [SeletorAutomaticoAmazon, string])[];
  /** When one control edits the whole object. */
  readonly controle: Extract<ControleFichaAmazon, { tipo: 'numero-unidade' }> | null;
}

export interface NoListaAmazon extends NoBase {
  readonly tipo: 'lista';
  readonly item: NoFichaAmazon;
  /** How many items may have our selector values; `null` = no such limit. */
  readonly maxNossos: number | null;
  /** How many items the whole list may have. */
  readonly maxItens: number | null;
}

export type NoFichaAmazon = NoFolhaAmazon | NoGrupoAmazon | NoListaAmazon;

/** A node, and every node inside it. */
export function nosSobAmazon(no: NoFichaAmazon): readonly NoFichaAmazon[] {
  if (no.tipo === 'folha') return [no];
  return [no, ...(no.tipo === 'lista' ? [no.item] : no.campos).flatMap(nosSobAmazon)];
}

export interface SecaoProjetadaAmazon {
  readonly id: string;
  readonly titulo: string;
  readonly descricao: string | null;
  /** The always-required ones first, then Amazon's order. It never changes while a person types. */
  readonly atributos: readonly string[];
}

export interface ProjecaoFichaAmazon {
  /** Every attribute is in exactly one section. */
  readonly secoes: readonly SecaoProjetadaAmazon[];
  readonly atributos: ReadonlyMap<string, NoFichaAmazon>;
}

/** Objects inside objects, from the attribute down. Deeper is a JSON box. */
const NIVEIS_MAXIMOS = 4;
/** Nodes per schema. A wide object repeated through `$ref` reaches millions within four levels. */
export const NOS_MAXIMOS = 20_000;

/** The last section: what Amazon put in no group. */
export const SECAO_OUTROS = { id: 'outros', titulo: 'Outros', descricao: null } as const;

/** A schema that describes a value. */
interface Lugar extends LugarNoEsquema {
  /** The schemas this one was reached through. Meeting one of them again is a loop. */
  readonly ativos: readonly unknown[];
  /** Under a `then`, an `else`, a `contains` or one branch of several: it may not apply. */
  readonly condicional: boolean;
}

interface Camada extends Lugar {
  readonly no: ObjetoJson;
}

interface Camadas {
  readonly certas: readonly Camada[];
  readonly condicionais: readonly Camada[];
  /** A layer that could not be read: the others are not the whole truth. */
  readonly motivo: MotivoJsonFichaAmazon | null;
}

/** What a node takes from the one that holds it. `titulo` is for a node with no title of its own. */
type Herdado = Pick<
  NoBase,
  'chave' | 'titulo' | 'oculto' | 'travaDepoisDeCriado' | 'exigidoPeloPai'
> & { readonly nivel: number };

/* --------------------------------- reading layers --------------------------------- */

/** The first answer, from the nearest layer on. */
function maisProximo<T>(camadas: readonly Camada[], ler: (no: ObjetoJson) => T | null): T | null {
  for (const { no } of camadas) {
    const lido = ler(no);
    if (lido !== null) return lido;
  }
  return null;
}

function textoEm(palavra: string): (no: ObjetoJson) => string | null {
  return (no) => {
    const texto = lerPropria(no, palavra);
    return typeof texto === 'string' && texto.trim() !== '' ? texto : null;
  };
}

/** Every value of one keyword that has the right type. */
function todos<T>(
  camadas: readonly Camada[],
  palavra: string,
  serve: (valor: unknown) => valor is T,
): readonly T[] {
  return camadas.map(({ no }) => lerPropria(no, palavra)).filter(serve);
}

function menor(numeros: readonly number[]): number | null {
  return numeros.length > 0 ? Math.min(...numeros) : null;
}

function maior(numeros: readonly number[]): number | null {
  return numeros.length > 0 ? Math.max(...numeros) : null;
}

function limitesDeTexto(camadas: readonly Camada[]): LimitesDeTexto {
  return {
    maxCaracteres: menor(todos(camadas, 'maxLength', ehContagem)),
    maxBytes: menor(todos(camadas, 'maxUtf8ByteLength', ehContagem)),
  };
}

function numeroDe(camadas: readonly Camada[], inteiro: boolean): NumeroFichaAmazon {
  return {
    inteiro,
    minimo: maior(todos(camadas, 'minimum', ehNumero)),
    maximo: menor(todos(camadas, 'maximum', ehNumero)),
    passo: maior(todos(camadas, 'multipleOf', ehPositivo)),
  };
}

function exemplosDe(camadas: readonly Camada[]): readonly string[] {
  const [exemplos = []] = todos(camadas, 'examples', (valor): valor is unknown[] =>
    Array.isArray(valor),
  );
  return exemplos.filter((e) => typeof e === 'string' || ehNumero(e)).map(String);
}

/** The closed list, from every `enum` and `const` of the layers; `null` when there is none. */
function opcoesFechadas(camadas: readonly Camada[]): OpcoesFichaAmazon | null {
  const listas: (readonly unknown[])[] = [];
  let rotulos: ReadonlyMap<string | null, string | undefined> | null = null;
  for (const { no } of camadas) {
    const lista = lerPropria(no, 'enum');
    const nomes = lerPropria(no, 'enumNames');
    const constante = lerPropria(no, 'const');
    // No value passes an empty `enum`, so the validator does not apply it either.
    if (ehListaComItens(lista)) {
      listas.push(lista);
      if (ehListaDeTextos(nomes) && nomes.length === lista.length) {
        rotulos ??= new Map(lista.map((valor, i) => [jsonCanonico(valor), nomes[i]]));
      }
    }
    if (constante !== undefined) listas.push([constante]);
  }
  const [primeira, ...outras] = listas;
  if (!primeira) return null;
  const valores = primeira.filter((valor) =>
    outras.every((lista) => jsonNaLista(valor, lista) === true),
  );
  return {
    valores,
    rotulos: rotulos && valores.map((valor) => rotulos.get(jsonCanonico(valor)) ?? ''),
    antigos: antigosDe(camadas),
  };
}

function antigosDe(camadas: readonly Camada[]): readonly unknown[] {
  return camadas.flatMap(({ no }) => valoresAntigos(no));
}

/** One type for the value; `'varios'` when there are more; `null` when nothing says it. */
function tipoDe(camadas: readonly Camada[]): string | null {
  const tipos = new Set<string>();
  for (const { no } of camadas) {
    const tipo = lerPropria(no, 'type');
    const nomes = typeof tipo === 'string' ? [tipo] : ehListaDeTextos(tipo) ? tipo : [];
    // In one list, `number` already takes every integer. Between two schemas, both must hold.
    const semSobra = nomes.includes('number') ? nomes.filter((n) => n !== 'integer') : nomes;
    for (const nome of semSobra) tipos.add(nome);
  }
  if (tipos.has('integer')) tipos.delete('number');
  if (tipos.size > 0) return tipos.size === 1 ? ([...tipos][0] ?? null) : 'varios';
  if (todos(camadas, 'properties', ehObjetoJson).length > 0) return 'object';
  if (camadas.some(({ no }) => lerPropria(no, 'items') !== undefined)) return 'array';
  const opcoes = opcoesFechadas(camadas)?.valores;
  return opcoes?.every((valor) => typeof valor === 'string') ? 'string' : null;
}

/** A branch that only asks for keys. An unknown keyword says nothing here, nor does `type: 'object'`. */
function soPedeChaves(ramo: unknown): boolean {
  if (!ehObjetoJson(ramo)) return false;
  return Object.entries(ramo).every(
    ([palavra, argumento]) =>
      palavra === 'required' ||
      (palavra === 'type' && argumento === 'object') ||
      !palavraDoEsquema(palavra),
  );
}

/** The `anyOf` and `oneOf` that say what the value is. One that only asks for keys does not. */
function escolhasDe(camadas: readonly Camada[]): readonly {
  readonly camada: Camada;
  readonly palavra: string;
  readonly ramos: readonly unknown[];
}[] {
  return camadas.flatMap((camada) =>
    ['anyOf', 'oneOf'].flatMap((palavra) => {
      const ramos = lerPropria(camada.no, palavra);
      const vale = Array.isArray(ramos) && !ramos.every(soPedeChaves);
      return vale ? [{ camada, palavra, ramos: ramos as readonly unknown[] }] : [];
    }),
  );
}

/** `value` + `unit`, a number and a closed list, and nothing else to fill in. */
function numeroComUnidade(campos: readonly NoFichaAmazon[]): NoGrupoAmazon['controle'] {
  const controleDe = (chave: string): ControleFichaAmazon | null => {
    const campo = campos.find((filho) => filho.chave === chave);
    return campo?.tipo === 'folha' ? campo.controle : null;
  };
  const numero = controleDe('value');
  const unidade = controleDe('unit');
  if (campos.length !== 2 || numero?.tipo !== 'numero' || unidade?.tipo !== 'lista') return null;
  const { tipo: _tipo, ...limites } = numero;
  return { tipo: 'numero-unidade', numero: limites, unidades: unidade.opcoes };
}

/** One control stands for the `value` and the `unit`, so what Amazon says of a part holds for it. */
function comOsAvisosDasPartes(base: NoBase, partes: readonly NoFichaAmazon[]): NoBase {
  const todos = [base, ...partes];
  return {
    ...base,
    ajuda: todos.find(({ ajuda }) => ajuda !== null)?.ajuda ?? null,
    exemplos: todos.find(({ exemplos }) => exemplos.length > 0)?.exemplos ?? [],
    oculto: partes.every(({ oculto }) => oculto),
    travaDepoisDeCriado: partes.some((parte) => parte.travaDepoisDeCriado),
  };
}

/* ---------------------------------- the projection --------------------------------- */

class Projetor {
  private nos = 0;

  constructor(
    private readonly raiz: ObjetoJson,
    private readonly contexto: ContextoFichaAmazon,
  ) {}

  /** The root is read like any object, but it is never a box: a part it cannot read hides no other. */
  atributos(): ReadonlyMap<string, NoFichaAmazon> {
    const raiz: Lugar = { no: this.raiz, caminho: '#', ativos: [], condicional: false };
    const herdado = { oculto: false, travaDepoisDeCriado: false };
    const nos = this.filhos(this.juntar([raiz]), herdado, 0);
    return new Map(nos.map((no) => [no.chave ?? '', no]));
  }

  private projetar(lugares: readonly Lugar[], herdado: Herdado): NoFichaAmazon {
    this.nos += 1;
    // Before the layers are read: past the limit, a node costs nothing.
    if (this.nos > NOS_MAXIMOS) return this.caixa(this.base([], herdado), M.limite);
    const camadas = this.juntar(lugares);
    const { certas } = camadas;
    const base = this.base(certas, herdado);
    if (camadas.motivo !== null) return this.caixa(base, camadas.motivo);
    const tipo = tipoDe(certas);
    if (tipo === 'object' || tipo === 'array') {
      if (escolhasDe(certas).length > 0) return this.caixa(base, M.alternativas);
      return tipo === 'object'
        ? this.grupo(base, camadas, herdado.nivel)
        : this.lista(base, camadas, herdado.nivel);
    }
    return { ...base, tipo: 'folha', controle: this.controle(certas, tipo), semSaida: false };
  }

  private base(certas: readonly Camada[], herdado: Herdado): NoBase {
    const { chave, exigidoPeloPai } = herdado;
    const oculto = maisProximo(certas, (no) => {
      const hidden = lerPropria(no, 'hidden');
      return typeof hidden === 'boolean' ? hidden : null;
    });
    return {
      chave,
      titulo: maisProximo(certas, textoEm('title')) ?? herdado.titulo,
      ajuda: maisProximo(certas, textoEm('description')),
      exemplos: exemplosDe(certas),
      oculto: herdado.oculto || oculto === true,
      travaDepoisDeCriado:
        herdado.travaDepoisDeCriado ||
        certas.some(({ no }) => lerPropria(no, 'editable') === false),
      exigidoPeloPai,
    };
  }

  private caixa(base: NoBase, motivo: MotivoJsonFichaAmazon, semSaida = false): NoFolhaAmazon {
    return { ...base, tipo: 'folha', controle: { tipo: 'json', motivo }, semSaida };
  }

  /** Every layer of one value, the nearest first. */
  private juntar(lugares: readonly Lugar[]): Camadas {
    const certas: Camada[] = [];
    const condicionais: Camada[] = [];
    const vistas = [new Set<unknown>(), new Set<unknown>()] as const;
    let motivo: MotivoJsonFichaAmazon | null = null;
    const fila = [...lugares];
    // The queue grows while it is read, so a nearer layer always comes first.
    for (const { no, caminho, ativos, condicional } of fila) {
      if (!ehObjetoJson(no)) continue;
      let problema: MotivoJsonFichaAmazon | null = null;
      // A condition that leads back here still asks for its names, and it makes no node of its own.
      if (!condicional && ativos.includes(no)) problema = M.ciclo;
      else if (ativos.length > PROFUNDIDADE_MAXIMA) problema = M.profundo;
      else if (ehOutroDocumento(no, caminho)) problema = M.referencia;
      const jaVistas = vistas[condicional ? 1 : 0];
      if (problema === null && !jaVistas.has(no)) {
        jaVistas.add(no);
        const camada = { no, caminho, ativos, condicional };
        (condicional ? condicionais : certas).push(camada);
        problema = this.enfileirar(camada, fila);
      }
      if (!condicional) motivo ??= problema;
    }
    return { certas, condicionais, motivo };
  }

  /** The schemas beside this one that look at the same value. */
  private enfileirar(camada: Camada, fila: Lugar[]): MotivoJsonFichaAmazon | null {
    const { no, caminho, condicional } = camada;
    const ativos = [...camada.ativos, no];
    const ref = lerPropria(no, '$ref');
    const alvo = resolverRef(this.raiz, ref);
    if (alvo) fila.push({ ...alvo, ativos, condicional });
    const condicoes = lerPropria(no, 'if') === undefined ? [] : ['then', 'else'];
    for (const palavra of ['allOf', 'anyOf', 'oneOf', ...condicoes]) {
      const talvez = condicional || palavra !== 'allOf';
      for (const lugar of subEsquemas(this.raiz, palavra, lerPropria(no, palavra), caminho)) {
        fila.push({ ...lugar, ativos, condicional: talvez });
      }
    }
    return ref !== undefined && !alvo ? M.referencia : null;
  }

  /** The properties, then the names only a `required` knows. */
  private filhos(
    { certas, condicionais }: Camadas,
    herdado: Pick<NoBase, 'oculto' | 'travaDepoisDeCriado'>,
    nivel: number,
    tituloDoPai?: string,
  ): readonly NoFichaAmazon[] {
    const lugares = new Map<string, Lugar[]>();
    const exigidos = new Set<string>();
    const sempre = new Set<string>();
    for (const camada of [...certas, ...condicionais]) {
      const { no, caminho, condicional } = camada;
      const propriedades = lerPropria(no, 'properties');
      const ativos = [...camada.ativos, no];
      for (const nome of ehObjetoJson(propriedades) ? Object.keys(propriedades) : []) {
        const aqui = descerNoEsquema(caminho, 'properties', nome);
        const lugar = { no: lerPropria(propriedades, nome), caminho: aqui, ativos, condicional };
        const outros = lugares.get(nome);
        if (outros) outros.push(lugar);
        else lugares.set(nome, [lugar]);
      }
      const nomes = lerPropria(no, 'required');
      for (const nome of ehListaDeTextos(nomes) ? nomes : []) {
        exigidos.add(nome);
        if (!condicional) sempre.add(nome);
      }
    }
    const daqui = (chave: string): Herdado => ({
      ...herdado,
      chave,
      // `value` is Amazon's name for "the value of this attribute": it says nothing to a person.
      titulo: (chave === 'value' && tituloDoPai) || chave,
      exigidoPeloPai: sempre.has(chave),
      nivel,
    });
    const nos: NoFichaAmazon[] = [];
    for (const [nome, daqueleNome] of lugares) {
      if (daqueleNome.some(({ condicional }) => !condicional)) {
        exigidos.delete(nome);
        nos.push(this.projetar(daqueleNome, daqui(nome)));
      }
    }
    // Beside `patternProperties`, the validator cannot tell which keys are refused.
    const fechado = certas.some(
      ({ no }) =>
        lerPropria(no, 'additionalProperties') === false &&
        lerPropria(no, 'patternProperties') === undefined,
    );
    for (const nome of exigidos) {
      this.nos += 1;
      nos.push(this.caixa(this.base([], daqui(nome)), M.semEsquema, fechado));
    }
    return nos;
  }

  private grupo(base: NoBase, camadas: Camadas, nivel: number): NoFichaAmazon {
    if (nivel >= NIVEIS_MAXIMOS) return this.caixa(base, M.profundo);
    const campos: NoFichaAmazon[] = [];
    const automaticos: (readonly [SeletorAutomaticoAmazon, string])[] = [];
    for (const filho of this.filhos(camadas, base, nivel + 1, base.titulo)) {
      const seletor = this.seletorAutomatico(filho);
      if (seletor) automaticos.push(seletor);
      else campos.push(filho);
    }
    if (campos.length === 0) return this.caixa(base, M.semPropriedades);
    const controle = numeroComUnidade(campos);
    const juntos = controle ? comOsAvisosDasPartes(base, campos) : base;
    return { ...juntos, tipo: 'grupo', campos, automaticos, controle };
  }

  /**
   * Ours to fill in: one of the three names, a text and, when its list is closed, a list that has our
   * value. No other limit is looked at.
   */
  private seletorAutomatico(no: NoFichaAmazon): readonly [SeletorAutomaticoAmazon, string] | null {
    const { chave } = no;
    if (chave === null || no.tipo !== 'folha' || !Object.hasOwn(this.contexto, chave)) return null;
    const nome = chave as SeletorAutomaticoAmazon;
    const valor = this.contexto[nome];
    const { controle } = no;
    const aceita =
      controle.tipo === 'texto' ||
      controle.tipo === 'texto-com-sugestoes' ||
      (controle.tipo === 'lista' && controle.opcoes.valores.includes(valor));
    return aceita ? [nome, valor] : null;
  }

  private lista(base: NoBase, camadas: Camadas, nivel: number): NoFichaAmazon {
    const { certas, condicionais } = camadas;
    const lugares: Lugar[] = [];
    for (const { no, caminho, ativos, condicional } of [...certas, ...condicionais]) {
      const contem = lerPropria(no, 'contains');
      if (contem !== undefined) {
        const aqui = descerNoEsquema(caminho, 'contains');
        lugares.push({ no: contem, caminho: aqui, ativos: [...ativos, no], condicional: true });
      }
      const items = lerPropria(no, 'items');
      if (items === undefined) continue;
      if (!condicional && !ehEsquema(items)) return this.caixa(base, M.itens);
      const aqui = descerNoEsquema(caminho, 'items');
      lugares.push({ no: items, caminho: aqui, ativos: [...ativos, no], condicional });
    }
    if (!lugares.some(({ condicional }) => !condicional)) return this.caixa(base, M.itens);
    const item = this.projetar(lugares, { ...base, chave: null, exigidoPeloPai: false, nivel });
    return {
      ...base,
      tipo: 'lista',
      item,
      maxNossos: menor(certas.flatMap(({ no }) => limiteDosNossos(no, item))),
      maxItens: menor(todos(certas, 'maxItems', ehContagem)),
    };
  }

  private controle(certas: readonly Camada[], tipo: string | null): ControleFichaAmazon {
    if (tipo === 'varios') return { tipo: 'json', motivo: M.variosTipos };
    if (tipo === 'boolean') return { tipo: 'sim-nao' };
    const opcoes = opcoesFechadas(certas);
    if (opcoes) return { tipo: 'lista', opcoes };
    const escolhas = escolhasDe(certas);
    if (escolhas.length > 1) return { tipo: 'json', motivo: M.alternativas };
    const [escolha] = escolhas;
    if (escolha) return this.escolha(certas, tipo, escolha);
    if (tipo === 'number' || tipo === 'integer') {
      return { tipo: 'numero', ...numeroDe(certas, tipo === 'integer') };
    }
    if (tipo !== 'string') return { tipo: 'json', motivo: M.semTipo };
    const formato = maisProximo(certas, textoEm('format'));
    if (formato === 'date') return { tipo: 'data' };
    return { tipo: 'texto', formato, ...limitesDeTexto(certas) };
  }

  /** The two choices Amazon uses: a list that also takes free text, and a date with or without time. */
  private escolha(
    certas: readonly Camada[],
    tipo: string | null,
    { camada, palavra, ramos: nos }: ReturnType<typeof escolhasDe>[number],
  ): ControleFichaAmazon {
    const ramos = nos.map((no, i) =>
      this.juntar([
        {
          no,
          caminho: descerNoEsquema(camada.caminho, palavra, i),
          ativos: [...camada.ativos, camada.no],
          condicional: false,
        },
      ]),
    );
    const semLeitura = ramos.find(({ motivo }) => motivo !== null)?.motivo;
    if (semLeitura) return { tipo: 'json', motivo: semLeitura };
    const tipos = new Set(ramos.map((ramo) => tipoDe(ramo.certas) ?? tipo));
    if (tipos.size > 1 || tipos.has('varios')) return { tipo: 'json', motivo: M.variosTipos };
    if (!tipos.has('string') || ramos.some((ramo) => escolhasDe(ramo.certas).length > 0)) {
      return { tipo: 'json', motivo: M.alternativas };
    }

    const listas = ramos.map((ramo) => opcoesFechadas(ramo.certas));
    const formatos = ramos.flatMap((ramo) => maisProximo(ramo.certas, textoEm('format')) ?? []);
    const opcoes = listas.find((lista) => lista !== null);
    const livre = ramos[listas.indexOf(null)];
    // Not a `oneOf`: there a value of the list would pass twice, which is an error.
    const aberta = palavra === 'anyOf' && nos.length === 2 && formatos.length === 0;
    if (aberta && opcoes && livre) {
      const antigos = [...antigosDe(certas), ...opcoes.antigos];
      const limites = limitesDeTexto([...certas, ...livre.certas]);
      return { tipo: 'texto-com-sugestoes', opcoes: { ...opcoes, antigos }, ...limites };
    }
    const soDatas = formatos.every((formato) => formato === 'date' || formato === 'date-time');
    if (soDatas && formatos.length === nos.length && !opcoes) {
      if (formatos.includes('date')) return { tipo: 'data' };
      return { tipo: 'texto', formato: 'date-time', ...limitesDeTexto(certas) };
    }
    return { tipo: 'json', motivo: M.alternativas };
  }
}

/**
 * `maxUniqueItems` counts the items of each COMBINATION of selector values. It limits our rows only
 * when a person cannot change the combination: no selector is a field on the screen. Two battery
 * types, with the type as a selector, are two rows.
 */
function limiteDosNossos(no: ObjetoJson, item: NoFichaAmazon): readonly number[] {
  const maximo = lerPropria(no, 'maxUniqueItems');
  const seletores = seletoresDe(no);
  if (!ehContagem(maximo) || !seletores?.length) return [];
  if (item.tipo !== 'grupo') return [];
  const daPessoa = item.campos.some(({ chave }) => chave !== null && seletores.includes(chave));
  return daPessoa ? [] : [maximo];
}

/** Amazon's groups in Amazon's order. The first group that names an attribute has it. */
function secoesDe(
  atributos: ReadonlyMap<string, NoFichaAmazon>,
  grupos: readonly GrupoDefinicaoAmazon[],
): readonly SecaoProjetadaAmazon[] {
  const restantes = new Set(atributos.keys());
  const secao = (
    { id, titulo, descricao }: Pick<SecaoProjetadaAmazon, 'id' | 'titulo' | 'descricao'>,
    nomes: Iterable<string>,
  ): SecaoProjetadaAmazon => {
    // `delete` is true only the first time, so a name listed twice is there once.
    const daqui = [...nomes].filter((nome) => restantes.delete(nome));
    const sempre = (nome: string): boolean => atributos.get(nome)?.exigidoPeloPai === true;
    const ordenados = [...daqui.filter(sempre), ...daqui.filter((nome) => !sempre(nome))];
    return { id, titulo, descricao, atributos: ordenados };
  };
  const secoes = grupos.map(({ id, titulo, descricao, atributos: nomes }) =>
    secao({ id, titulo: titulo?.trim() ? titulo : id, descricao }, nomes),
  );
  return [...secoes, secao(SECAO_OUTROS, [...restantes])].filter(
    ({ atributos: nomes }) => nomes.length > 0,
  );
}

/** The form of a product type. Never throws; the same schema always gives the same form. */
export function projetarFichaAmazon(
  esquema: Readonly<Record<string, unknown>>,
  grupos: readonly GrupoDefinicaoAmazon[],
  contexto: ContextoFichaAmazon,
): ProjecaoFichaAmazon {
  const atributos = new Projetor(esquema, contexto).atributos();
  return { atributos, secoes: secoesDe(atributos, grupos) };
}

/**
 * The node at a value path: `caminho[0]` is the attribute, and an index steps into a list's item.
 * `null` for a path the form does not know, and for a selector the ERP fills in.
 */
export function noNoCaminhoAmazon(
  projecao: ProjecaoFichaAmazon,
  caminho: CaminhoFichaAmazon,
): NoFichaAmazon | null {
  const [atributo, ...passos] = caminho;
  let no = projecao.atributos.get(String(atributo)) ?? null;
  for (const passo of passos) {
    if (no?.tipo === 'lista' && typeof passo === 'number') no = no.item;
    else if (no?.tipo === 'grupo') no = no.campos.find(({ chave }) => chave === passo) ?? null;
    else return null;
  }
  return no;
}

/** One text per path, for a DOM id or a map key: two fields of one form never share it. */
export function idDoCampoAmazon(caminho: CaminhoFichaAmazon): string {
  return descerNoEsquema('', ...caminho);
}
