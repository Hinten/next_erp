import {
  atributosLidos,
  descerNoEsquema,
  ehEsquema,
  ehOutroDocumento,
  palavraDoEsquema,
  pedeSemNome,
  resolverRef,
} from './esquema';
import {
  type ObjetoJson,
  PROFUNDIDADE_MAXIMA,
  type TipoJson,
  ehObjetoJson,
  itensJson,
  jsonCanonico,
  lerPropria,
  tipoJson,
} from './jsonCanonico';
import { type Conferencia, ehListaDeTextos } from './palavrasPadrao';
import {
  type CaminhoFichaAmazon,
  type ErroFichaAmazon,
  NIVEL_FICHA_AMAZON as N,
  type NivelFichaAmazon,
  REGRA_FICHA_AMAZON as R,
  type RegraFichaAmazon,
  type RegraNaoVerificadaAmazon,
  type ResultadoFichaAmazon,
} from './regras';

/**
 * The listing validator (master plan step 10): an Amazon listing draft against the JSON Schema of
 * its product type, which is Draft 2019-09 plus Amazon's own keywords
 * (https://developer-docs.amazon.com/sp-api/docs/product-type-definition-meta-schema). One pure
 * interpreter for the browser, on each edit, and for the server. No `eval`, no compile step, so
 * nothing is cached between two calls.
 *
 * It guides; Amazon decides. A draft with no error here can still be refused.
 *
 * ## "Not verified" never invents a verdict
 *
 * A sub-schema PASSES, FAILS or is UNSURE. It fails when a known rule fails. It is unsure when no
 * known rule fails and one could not be checked. Then:
 * - `if` unsure: neither `then` nor `else` is applied;
 * - `not` unsure: no error;
 * - `anyOf`, `contains`: one sure pass is a pass; else unsure, no error;
 * - `oneOf`: two sure passes are an error; else unsure, no error.
 *
 * The rules that made it unsure are added to `regrasNaoVerificadas`. When the verdict was sure
 * without them, they are not: they decided nothing.
 *
 * A value that is not known YET is one more thing that could not be checked. The browser names the
 * attributes only the send computes; while one is absent, whatever would read it is unsure: a
 * `required` that asks for it, a `properties` that describes it, an `additionalProperties` that would
 * judge it, a `const` or an `enum` of the whole draft. So a condition on the price gives no verdict,
 * and what another condition requires stays required. The row follows the same rule: only where it
 * decided. No error and no cause names such an attribute.
 *
 * ## What the person sees
 *
 * - The errors inside an `if`, a `not`, an `anyOf`, a `oneOf` or a `contains` are not shown: each of
 *   the last four gives ONE error at the field.
 * - Two errors are the same one when the value, the attributes, the rule and its parameters are the
 *   same, whatever the place in the schema. The one kept is the first. Its `porCausaDe` is the union,
 *   or `[]` when one of them applies to every draft. Where the parameters say nothing of what was
 *   asked (`contains`, `not: { enum }`), the place in the schema tells two errors apart.
 * - A deprecated value inside a branch of an `anyOf` / `oneOf` that passes is still a warning.
 *
 * ## Decisions the standard or Amazon leaves open
 *
 * - A value JSON cannot carry (`NaN`, `Infinity`, a `Date`) fails as `type` wherever it is, also
 *   where no schema looks: `JSON.stringify` would send something else.
 * - `additionalProperties` beside `patternProperties` (which is not applied) is not verified: a key
 *   outside `properties` may match one of the patterns. The same beside a malformed `properties`.
 * - `porCausaDe` of a condition on the whole draft = the attributes its `if` names; of a condition
 *   inside an attribute = that attribute. Sorted by name, so it does not depend on how the
 *   conditions are nested. A condition that names no attribute (`if: true`) counts as no condition.
 * - Termination: a `$ref` to a schema already being applied to the same value, or more than
 *   {@link PROFUNDIDADE_MAXIMA} levels, is not verified (`ciclo`). Every step into a sub-schema is a
 *   level, so a chain of 100 `else` ends there too. A schema whose `$ref`s double the work at each
 *   level is cut at {@link PASSOS_MAXIMOS} steps (`limite`), far above what a real draft needs.
 * - The limit counts steps, not time. One `pattern` that backtracks badly can still be slow:
 *   JavaScript cannot interrupt a regular expression.
 */

/** Steps allowed per call: one sub-schema on one value, or one name of a `properties`. */
export const PASSOS_MAXIMOS = 200_000;

/** Ordered: the verdict of a schema is the highest of its rules'. */
const VEREDITO = { passa: 0, incerto: 1, falha: 2 } as const;
type Veredito = (typeof VEREDITO)[keyof typeof VEREDITO];

type Parametros = ErroFichaAmazon['parametros'];

/** What one call shares between all its evaluations. */
interface Chamada {
  readonly raiz: unknown;
  /** `false` also shows the errors inside `anyOf`, `oneOf` and `contains`. */
  readonly dobrar: boolean;
  /** The `$ref` targets being applied, each with its value path. */
  readonly refsAtivos: Set<string>;
  /** The attributes whose value is not known yet. */
  readonly desconhecidos: ReadonlySet<string>;
  passos: number;
}

interface Lugar {
  readonly caminho: CaminhoFichaAmazon;
  readonly esquema: string;
  readonly porCausaDe: readonly string[];
  readonly nivel: number;
}

interface Coleta {
  readonly erros: ErroFichaAmazon[];
  readonly naoVerificadas: RegraNaoVerificadaAmazon[];
  /** What waits for a value not known yet: a row only if a verdict turns out to depend on it. */
  readonly esperas: RegraNaoVerificadaAmazon[];
  /** Attribute required at the root, and the conditions that require it. `[]` = always. */
  readonly obrigatorios: Map<string, readonly string[]>;
}

/** A sub-schema judged apart: the keyword that holds it decides what leaves its `coleta`. */
interface Ramo {
  readonly esquema: unknown;
  readonly veredito: Veredito;
  readonly coleta: Coleta;
}

function novaColeta(): Coleta {
  return { erros: [], naoVerificadas: [], esperas: [], obrigatorios: new Map() };
}

/** A loop: `push(...origem)` with a very long list overflows the stack. */
function anexar<T>(destino: T[], origem: Iterable<T>): void {
  for (const item of origem) destino.push(item);
}

function somarNomes(a: readonly string[], b: readonly string[]): readonly string[] {
  return [...new Set([...a, ...b])].sort();
}

/** One rule switched on twice: `[]` (it always applies) wins, else both reasons. */
function juntarCausas(a: readonly string[], b: readonly string[]): readonly string[] {
  return a.length === 0 || b.length === 0 ? [] : somarNomes(a, b);
}

function avaliar(
  chamada: Chamada,
  esquema: unknown,
  valor: unknown,
  lugar: Lugar,
  coleta: Coleta,
): Veredito {
  return new Avaliacao(chamada, valor, lugar, coleta).aplicar(esquema);
}

/** One schema on one value. */
class Avaliacao {
  private veredito: Veredito = VEREDITO.passa;

  constructor(
    private readonly chamada: Chamada,
    private readonly valor: unknown,
    private readonly lugar: Lugar,
    private readonly coleta: Coleta,
  ) {}

  aplicar(esquema: unknown): Veredito {
    const { chamada, lugar } = this;
    const tipo = tipoJson(this.valor);
    chamada.passos += 1;
    if (lugar.nivel > PROFUNDIDADE_MAXIMA) this.naoVerificar('ciclo');
    else if (chamada.passos > PASSOS_MAXIMOS) this.naoVerificar('limite');
    else if (tipo === null) this.registrar(R.type, null, { tipos: [] });
    else if (esquema === false) this.registrar(R.falseSchema, null, {});
    else if (ehOutroDocumento(esquema, lugar.esquema)) this.naoVerificar('$id', '$id');
    else if (ehObjetoJson(esquema)) this.aplicarPalavras(esquema, tipo);
    else if (esquema !== true) this.naoVerificar('schema');
    return this.veredito;
  }

  private aplicarPalavras(esquema: ObjetoJson, tipo: TipoJson): void {
    for (const palavra of Object.keys(esquema)) {
      const argumento = esquema[palavra];
      const linha = palavraDoEsquema(palavra);
      // `null`: information only. Another type: the keyword asks nothing of this value.
      if (argumento === undefined || linha === null) continue;
      if (linha?.tipo && linha.tipo !== tipo) continue;
      if (!linha?.aceita(argumento)) this.naoVerificar(palavra, palavra);
      else if ('conferir' in linha) this.conferir(linha, palavra, argumento, esquema);
      else this.aplicarEstrutura(palavra, argumento, esquema);
    }
  }

  private conferir(
    linha: Conferencia,
    palavra: string,
    argumento: unknown,
    esquema: ObjetoJson,
  ): void {
    if ((palavra === 'const' || palavra === 'enum') && this.faltaSaber()) {
      return this.esperar(palavra);
    }
    const falha = linha.conferir(argumento, this.valor, esquema);
    if (falha === undefined) this.naoVerificar(palavra, palavra);
    if (!falha) return;
    const aviso = linha.regra === R.minUniqueItems || linha.regra === R.enumDeprecated;
    this.registrar(linha.regra, palavra, falha, [], aviso ? N.aviso : N.erro);
    if (linha.regra === R.minUniqueItems) this.marcar(VEREDITO.incerto);
  }

  private aplicarEstrutura(palavra: string, argumento: unknown, esquema: ObjetoJson): void {
    switch (palavra) {
      case '$ref':
        return this.aplicarRef(argumento);
      case 'allOf':
        for (const [i, no] of (argumento as readonly unknown[]).entries()) {
          this.aplicarAqui(no, this.noMesmoValor(palavra, i));
        }
        return;
      case 'anyOf':
        return this.escolher(R.anyOf, argumento as readonly unknown[]);
      case 'oneOf':
        return this.escolher(R.oneOf, argumento as readonly unknown[]);
      case 'not': {
        const ramo = this.aParte(argumento, this.valor, this.noMesmoValor(palavra));
        if (ramo.veredito === VEREDITO.incerto) this.ficarIncerto([ramo], [argumento]);
        if (ramo.veredito === VEREDITO.passa) {
          const proibidos = soExige(argumento) ? chavesExigidas(argumento, this.valor) : null;
          this.registrar(R.not, palavra, { proibidos }, this.lidosPor(argumento));
        }
        return;
      }
      case 'if':
        return this.aplicarCondicao(argumento, esquema);
      case 'required':
        return this.exigir(argumento as readonly string[]);
      case 'properties':
        for (const nome of Object.keys(argumento as ObjetoJson)) {
          this.chamada.passos += 1;
          const campo = lerPropria(this.valor, nome);
          if (campo !== undefined) {
            this.aplicarNoFilho((argumento as ObjetoJson)[nome], campo, nome, palavra, nome);
          } else if (this.desconhecido(nome)) this.esperar(palavra);
        }
        return;
      case 'additionalProperties':
        return this.aplicarAsOutras(argumento, esquema);
      case 'items':
        for (const [i, item] of itensJson(this.valor as readonly unknown[]).entries()) {
          this.aplicarNoFilho(argumento, item, i, palavra);
        }
        return;
      case 'contains':
        // `minContains: 0` would make `contains` always pass. Those two already have their row.
        if (lerPropria(esquema, 'minContains') !== undefined) return;
        if (lerPropria(esquema, 'maxContains') !== undefined) return;
        return this.procurarItem(argumento);
      default:
        // `then`, `else` and `selectors` are read by the keyword they sit beside.
        return;
    }
  }

  /* ------------------------------- keywords ------------------------------- */

  private aplicarRef(ref: unknown): void {
    const { chamada, lugar } = this;
    const alvo = resolverRef(chamada.raiz, ref);
    if (alvo === null) return this.naoVerificar('$ref', '$ref');
    const chave = JSON.stringify([alvo.caminho, lugar.caminho]);
    if (chamada.refsAtivos.has(chave)) return this.naoVerificar('ciclo', '$ref');
    chamada.refsAtivos.add(chave);
    this.aplicarAqui(alvo.no, { ...lugar, esquema: alvo.caminho, nivel: lugar.nivel + 1 });
    chamada.refsAtivos.delete(chave);
  }

  private aplicarCondicao(condicao: unknown, esquema: ObjetoJson): void {
    const ramos = { then: lerPropria(esquema, 'then'), else: lerPropria(esquema, 'else') };
    if (ramos.then === undefined && ramos.else === undefined) return;
    const teste = this.aParte(condicao, this.valor, this.noMesmoValor('if'));
    if (teste.veredito === VEREDITO.incerto) {
      return this.ficarIncerto([teste], [ramos.then, ramos.else]);
    }
    const nome = teste.veredito === VEREDITO.passa ? 'then' : 'else';
    // Absent, or malformed: then it already has its own row.
    if (!ehEsquema(ramos[nome])) return;
    const porCausaDe = somarNomes(this.lugar.porCausaDe, this.lidosPor(condicao));
    this.aplicarAqui(ramos[nome], { ...this.noMesmoValor(nome), porCausaDe });
  }

  private exigir(nomes: readonly string[]): void {
    const { coleta, lugar } = this;
    for (const nome of nomes) {
      if (this.desconhecido(nome)) {
        this.esperar('required');
        continue;
      }
      if (lugar.caminho.length === 0) {
        const antes = coleta.obrigatorios.get(nome) ?? lugar.porCausaDe;
        coleta.obrigatorios.set(nome, juntarCausas(antes, lugar.porCausaDe));
      }
      if (lerPropria(this.valor, nome) === undefined) {
        this.registrar(R.required, 'required', { faltando: nome }, [nome]);
      }
    }
  }

  /** `additionalProperties`: the keys that `properties` does not name. */
  private aplicarAsOutras(argumento: unknown, esquema: ObjetoJson): void {
    const palavra = 'additionalProperties';
    const { properties: conhecidas = {} } = esquema;
    const daParaSaber =
      ehObjetoJson(conhecidas) && lerPropria(esquema, 'patternProperties') === undefined;
    for (const nome of Object.keys(this.valor as ObjetoJson)) {
      const campo = lerPropria(this.valor, nome);
      if (campo === undefined || lerPropria(conhecidas, nome) !== undefined) continue;
      if (!daParaSaber) return this.naoVerificar(palavra, palavra);
      if (argumento === false) {
        this.registrar(R.additionalProperties, palavra, { chave: nome }, [nome]);
      } else {
        this.aplicarNoFilho(argumento, campo, nome, palavra);
      }
    }
    if (argumento !== true && this.faltaSaber(conhecidas)) this.esperar(palavra);
  }

  private procurarItem(esquema: unknown): void {
    const ramos: Ramo[] = [];
    for (const [i, item] of itensJson(this.valor as readonly unknown[]).entries()) {
      const ramo = this.aParte(esquema, item, this.noFilho(i, 'contains'));
      if (ramo.veredito === VEREDITO.passa) return;
      ramos.push(ramo);
    }
    if (ramos.some((ramo) => ramo.veredito === VEREDITO.incerto)) return this.ficarIncerto(ramos);
    this.mostrarRamos(ramos);
    this.registrar(R.contains, 'contains', {});
  }

  private escolher(regra: typeof R.anyOf | typeof R.oneOf, lista: readonly unknown[]): void {
    const soUma = regra === R.oneOf;
    const passam: Ramo[] = [];
    const incertos: Ramo[] = [];
    const falham: Ramo[] = [];
    for (const [i, no] of lista.entries()) {
      const ramo = this.aParte(no, this.valor, this.noMesmoValor(regra, i));
      if (ramo.veredito === VEREDITO.passa) passam.push(ramo);
      else if (ramo.veredito === VEREDITO.incerto) incertos.push(ramo);
      else falham.push(ramo);
      if (soUma && passam.length === 2) break;
    }
    const maisDeUma = soUma && passam.length === 2;
    if (!maisDeUma && incertos.length > 0 && (soUma || passam.length === 0)) {
      return this.ficarIncerto(incertos, lista);
    }
    if (!maisDeUma && passam.length > 0) {
      // A branch that surely passes can only hold warnings.
      for (const ramo of passam) anexar(this.coleta.erros, ramo.coleta.erros);
      return;
    }
    this.mostrarRamos(falham);
    const { length: profundidade } = this.lugar.caminho;
    const parametros = {
      alternativas: maisDeUma
        ? chavesQueSeExcluem(passam, this.valor)
        : soFaltaPreencher(falham, profundidade),
      formatos: maisDeUma ? null : soFormatos(falham, profundidade),
      maisDeUma,
    };
    this.registrar(regra, regra, parametros, this.lidosPor({ anyOf: lista }));
  }

  /* -------------------------------- places -------------------------------- */

  private noMesmoValor(...passos: readonly (string | number)[]): Lugar {
    const { lugar } = this;
    const esquema = descerNoEsquema(lugar.esquema, ...passos);
    return { ...lugar, esquema, nivel: lugar.nivel + 1 };
  }

  private noFilho(passo: string | number, ...passos: readonly (string | number)[]): Lugar {
    return { ...this.noMesmoValor(...passos), caminho: [...this.lugar.caminho, passo] };
  }

  private aplicarAqui(esquema: unknown, lugar: Lugar): void {
    this.marcar(avaliar(this.chamada, esquema, this.valor, lugar, this.coleta));
  }

  private aplicarNoFilho(
    esquema: unknown,
    filho: unknown,
    passo: string | number,
    ...passos: readonly string[]
  ): void {
    const lugar = this.noFilho(passo, ...passos);
    this.marcar(avaliar(this.chamada, esquema, filho, lugar, this.coleta));
  }

  private aParte(esquema: unknown, valor: unknown, lugar: Lugar): Ramo {
    const coleta = novaColeta();
    return { esquema, veredito: avaliar(this.chamada, esquema, valor, lugar, coleta), coleta };
  }

  /* -------------------------------- results ------------------------------- */

  private marcar(veredito: Veredito): void {
    if (veredito > this.veredito) this.veredito = veredito;
  }

  /** An attribute with no value here, and nobody can tell yet whether it will have one. */
  private desconhecido(nome: string): boolean {
    const { chamada, lugar, valor } = this;
    const ehAtributo = lugar.caminho.length === 0;
    return ehAtributo && chamada.desconhecidos.has(nome) && lerPropria(valor, nome) === undefined;
  }

  /** Is some attribute not known yet? `menos`: an object whose names do not count. */
  private faltaSaber(menos: unknown = {}): boolean {
    return [...this.chamada.desconhecidos].some(
      (nome) => this.desconhecido(nome) && lerPropria(menos, nome) === undefined,
    );
  }

  private esperar(palavra: string): void {
    const { caminho, esquema } = this.lugar;
    const caminhoEsquema = descerNoEsquema(esquema, palavra);
    this.coleta.esperas.push({ regra: palavra, caminhoEsquema, caminho, esperaEnvio: true });
    this.marcar(VEREDITO.incerto);
  }

  /** `palavra` is the keyword's own path; without one, the row is at the schema itself. */
  private naoVerificar(regra: string, palavra?: string): void {
    const { caminho, esquema } = this.lugar;
    const caminhoEsquema = palavra ? descerNoEsquema(esquema, palavra) : esquema;
    this.coleta.naoVerificadas.push({ regra, caminhoEsquema, caminho });
    this.marcar(VEREDITO.incerto);
  }

  /** `daRaiz`: the attributes a root-level error speaks of. Deeper, it is the attribute itself. */
  private registrar(
    regra: RegraFichaAmazon,
    palavra: string | null,
    parametros: Parametros,
    daRaiz: readonly string[] = [],
    nivel: NivelFichaAmazon = N.erro,
  ): void {
    const { caminho, esquema, porCausaDe } = this.lugar;
    const atributos = caminho.length > 0 ? [String(caminho[0])] : daRaiz;
    this.coleta.erros.push({
      atributo: atributos.length === 1 ? (atributos[0] ?? null) : null,
      atributos,
      porCausaDe,
      caminho,
      caminhoEsquema: palavra ? descerNoEsquema(esquema, palavra) : esquema,
      regra,
      parametros,
      nivel,
    });
    if (nivel === N.erro) this.marcar(VEREDITO.falha);
  }

  /**
   * No verdict: the rows that were missing in the unsure branches go up. `pedidos`: the schemas that
   * would ask for something of the draft if there were one.
   */
  private ficarIncerto(ramos: readonly Ramo[], pedidos: readonly unknown[] = []): void {
    const { naoVerificadas } = this.coleta;
    // It reads all of `pedidos`, at every level of a nested rule: only when a row waits, and once.
    let soDoEnvio: boolean | null = null;
    const soPedeDoEnvio = (): boolean => {
      const { desconhecidos, raiz } = this.chamada;
      const pedido = { allOf: pedidos };
      const nomes = atributosLidos(raiz, pedido);
      const soEles = nomes.length > 0 && nomes.every((nome) => desconhecidos.has(nome));
      return soEles && !pedeSemNome(raiz, pedido);
    };
    for (const { veredito, coleta } of ramos) {
      if (veredito !== VEREDITO.incerto) continue;
      for (const lista of [coleta.naoVerificadas, coleta.esperas]) {
        for (const { esperaEnvio, ...linha } of lista) {
          const calar = esperaEnvio && (soDoEnvio ??= soPedeDoEnvio());
          naoVerificadas.push(calar ? { ...linha, esperaEnvio } : linha);
        }
      }
      for (const { regra, caminhoEsquema, caminho } of coleta.erros) {
        if (regra === R.minUniqueItems) naoVerificadas.push({ regra, caminhoEsquema, caminho });
      }
    }
    this.marcar(VEREDITO.incerto);
  }

  private mostrarRamos(ramos: readonly Ramo[]): void {
    if (this.chamada.dobrar) return;
    for (const ramo of ramos) anexar(this.coleta.erros, ramo.coleta.erros);
  }

  private lidosPor(esquema: unknown): readonly string[] {
    const { caminho } = this.lugar;
    if (caminho.length > 0) return [String(caminho[0])];
    return atributosLidos(this.chamada.raiz, esquema).filter((nome) => !this.desconhecido(nome));
  }
}

/** The keys a schema's own `required` asks of this value; `null` when there are none. */
function chavesExigidas(esquema: unknown, valor: unknown): readonly string[] | null {
  const nomes = lerPropria(esquema, 'required');
  return ehObjetoJson(valor) && ehListaDeTextos(nomes) && nomes.length > 0 ? nomes : null;
}

/** Nothing but `required`: `not: { required: ['x'] }` means "x must be empty". */
function soExige(esquema: unknown): boolean {
  return (
    ehObjetoJson(esquema) &&
    Object.keys(esquema).every((p) => p === 'required' || palavraDoEsquema(p) === null)
  );
}

type Alternativas = readonly (readonly string[])[];

/** Two branches of a `oneOf` pass: the keys each one asks for, when that tells them apart. */
function chavesQueSeExcluem(ramos: readonly Ramo[], valor: unknown): Alternativas | null {
  const listas = ramos.flatMap(({ esquema }) => {
    const nomes = chavesExigidas(esquema, valor);
    return nomes ? [nomes] : [];
  });
  const diferentes = new Set(listas.map((nomes) => jsonCanonico([...nomes].sort())));
  return diferentes.size === ramos.length ? listas : null;
}

/** What is wrong in a branch that failed, when all of it is about this very value. */
function errosDaqui({ coleta }: Ramo, profundidade: number): readonly ErroFichaAmazon[] {
  const erros = coleta.erros.filter((erro) => erro.nivel === N.erro);
  return erros.every((erro) => erro.caminho.length === profundidade) ? erros : [];
}

/**
 * The keys each branch misses, when missing keys of this very object is all that is wrong in it. A
 * branch that failed for another reason is left out; `null` when none is left. A branch whose one
 * error is another "fill in one of these" gives its options.
 */
function soFaltaPreencher(ramos: readonly Ramo[], profundidade: number): Alternativas | null {
  const alternativas: (readonly string[])[] = [];
  for (const ramo of ramos) {
    const erros = errosDaqui(ramo, profundidade);
    const [primeiro] = erros;
    if (!primeiro) continue;
    const { alternativas: deDentro, maisDeUma } = primeiro.parametros;
    if (erros.every((erro) => erro.regra === R.required)) {
      alternativas.push([...new Set(erros.map((erro) => String(erro.parametros.faltando)))]);
    } else if (erros.length === 1 && deDentro && !maisDeUma) {
      anexar(alternativas, deDentro as Alternativas);
    }
  }
  return alternativas.length > 0 ? alternativas : null;
}

/** The formats, when the format is all that is wrong in every branch: the date / date-time pair. */
function soFormatos(ramos: readonly Ramo[], profundidade: number): readonly unknown[] | null {
  const formatos: unknown[] = [];
  for (const ramo of ramos) {
    const erros = errosDaqui(ramo, profundidade);
    if (erros.length !== 1 || erros[0]?.regra !== R.format) return null;
    formatos.push(erros[0].parametros.formato);
  }
  return formatos;
}

/**
 * The rules whose parameters may say nothing of what was asked. Then no parameter is a list, and the
 * schema path is the identity.
 */
const PODEM_NAO_DIZER: ReadonlySet<RegraFichaAmazon> = new Set<RegraFichaAmazon>([
  R.anyOf,
  R.oneOf,
  R.not,
  R.contains,
  R.falseSchema,
]);

function semRepetirErros(erros: readonly ErroFichaAmazon[]): ErroFichaAmazon[] {
  const unicos = new Map<string, ErroFichaAmazon>();
  // One long `enum` can fail at many items: its text is made once.
  const listas = new Map<unknown, string | null>();
  const textoDe = ({ aceitos, ...resto }: Parametros): string | null => {
    if (aceitos === undefined) return jsonCanonico(resto);
    const texto = listas.get(aceitos) ?? jsonCanonico(aceitos);
    listas.set(aceitos, texto);
    return texto;
  };
  for (const erro of erros) {
    const { atributos, caminho, caminhoEsquema, parametros, regra } = erro;
    const diz = !PODEM_NAO_DIZER.has(regra) || Object.values(parametros).some(Array.isArray);
    const pedido = (diz ? textoDe(parametros) : null) ?? { em: caminhoEsquema };
    const chave = JSON.stringify([caminho, atributos, regra, pedido]);
    const igual = unicos.get(chave);
    const porCausaDe = igual ? juntarCausas(igual.porCausaDe, erro.porCausaDe) : erro.porCausaDe;
    unicos.set(chave, { ...(igual ?? erro), porCausaDe });
  }
  return [...unicos.values()];
}

function semRepetirLinhas(
  linhas: readonly RegraNaoVerificadaAmazon[],
): readonly RegraNaoVerificadaAmazon[] {
  const unicas = new Map<string, RegraNaoVerificadaAmazon>();
  for (const linha of linhas) {
    const chave = JSON.stringify([linha.regra, linha.caminhoEsquema, linha.caminho]);
    // Told for one reason and not for the other: told.
    if (!linha.esperaEnvio || !unicas.has(chave)) unicas.set(chave, linha);
  }
  return [...unicas.values()];
}

/**
 * The draft, value by value: what JSON cannot carry is an error also where no schema looks. `true`
 * accepts everything else. `false` = it stopped, at the first value too deep (a cyclic object) or
 * over the limit: one row says it.
 */
function conferirValores(chamada: Chamada, valor: unknown, lugar: Lugar, coleta: Coleta): boolean {
  const veredito = avaliar(chamada, true, valor, lugar, coleta);
  if (veredito !== VEREDITO.passa) return veredito === VEREDITO.falha;
  if (typeof valor !== 'object' || valor === null) return true;
  const filhos = Array.isArray(valor) ? [...itensJson(valor).entries()] : Object.entries(valor);
  return filhos.every(([passo, filho]) => {
    const abaixo = { ...lugar, caminho: [...lugar.caminho, passo], nivel: lugar.nivel + 1 };
    return filho === undefined || conferirValores(chamada, filho, abaixo, coleta);
  });
}

/**
 * The whole evaluation. Not in the barrel: `dobrar: false` exists for the comparison with ajv, which
 * lists the errors inside `anyOf`, `oneOf` and `contains` too.
 */
export function percorrerFichaAmazon(
  esquema: Readonly<Record<string, unknown>>,
  valores: Readonly<Record<string, unknown>>,
  dobrar = true,
  desconhecidos: ReadonlySet<string> = new Set(),
): ResultadoFichaAmazon & { readonly obrigatorios: ReadonlyMap<string, readonly string[]> } {
  const coleta = novaColeta();
  const refsAtivos = new Set<string>();
  const chamada: Chamada = { raiz: esquema, dobrar, refsAtivos, desconhecidos, passos: 0 };
  const lugar: Lugar = { caminho: [], esquema: '#', porCausaDe: [], nivel: 0 };
  avaliar(chamada, esquema, valores, lugar, coleta);
  conferirValores({ ...chamada, passos: 0 }, valores, lugar, coleta);
  const erros = semRepetirErros(coleta.erros);
  return {
    erros: [N.erro, N.aviso].flatMap((nivel) => erros.filter((erro) => erro.nivel === nivel)),
    regrasNaoVerificadas: semRepetirLinhas(coleta.naoVerificadas),
    obrigatorios: coleta.obrigatorios,
  };
}

/** The draft's errors and warnings, and the rules nobody checked. Never throws. */
export function validarFichaAmazon(
  esquema: Readonly<Record<string, unknown>>,
  valores: Readonly<Record<string, unknown>>,
): ResultadoFichaAmazon {
  const { erros, regrasNaoVerificadas } = percorrerFichaAmazon(esquema, valores);
  return { erros, regrasNaoVerificadas };
}
