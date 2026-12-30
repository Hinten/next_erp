/**
 * The tool loop of an agent: ask the model, run the tools it calls, hand the
 * results back, until it answers or something stops it.
 *
 * Manual, not the SDK's automatic loop: we need to count every call, refuse a
 * tool after the deadline, and stop at the tool that ends the turn.
 *
 * `ConversarFn` is the seam, like `GenerateFn` in `./provider`: nothing here knows
 * the SDK, and every test drives a fake.
 *
 * ⚠️ An answer from here is text a model wrote. Whether it may reach a customer is
 * for the caller to decide.
 */
import type { TurnoIa, UsoTurnoIa } from '@delfrance/schemas';
import { z } from 'zod';
import type { AiInlineImage } from '../prompt';

/** One tool the model may call, with its arguments not yet checked. */
export interface ChamadaFerramenta {
  /** Echoed back in the result. The provider does not always send one. */
  id: string | null;
  nome: string;
  args: unknown;
}

export interface ResultadoFerramenta {
  id: string | null;
  nome: string;
  resposta: { ok: true; saida: Record<string, unknown> } | { ok: false; erro: string };
}

export type MensagemAgente =
  | { papel: 'usuario'; texto: string; midias?: AiInlineImage[] }
  /** Something said in an earlier turn. */
  | { papel: 'modelo'; texto: string }
  /**
   * What the model said in THIS turn, exactly as it came. ⚠️ Never rebuild it from
   * the text and the calls: Gemini 3 answers 400 when a thought signature is
   * missing or moved.
   */
  | { papel: 'eco'; conteudo: unknown }
  /** One result for each call of the `eco` before it, in the same order. */
  | { papel: 'ferramentas'; resultados: ResultadoFerramenta[] };

export interface DeclaracaoFerramenta {
  nome: string;
  descricao: string;
  /** JSON Schema of the arguments. */
  parametros: Record<string, unknown>;
}

export type Raciocinio = 'minimo' | 'baixo' | 'medio' | 'alto';

export interface ConversarArgs {
  modelo: string;
  instrucao: string;
  mensagens: readonly MensagemAgente[];
  ferramentas: readonly DeclaracaoFerramenta[];
  temperatura?: number | null;
  /** ⚠️ Covers what the model thinks AND what it writes. */
  maxOutputTokens?: number | null;
  /** Null = the model's own default, which differs a lot between models. */
  raciocinio?: Raciocinio | null;
  sinal: AbortSignal;
}

export interface RespostaModelo {
  /**
   * - `completa`: finished by itself; the only one whose text or calls may be used.
   * - `truncada`: ran out of tokens, so both may be cut in half.
   * - `bloqueada`: the provider refused.
   * - `invalida`: nothing usable, and asking again may work.
   */
  estado: 'completa' | 'truncada' | 'bloqueada' | 'invalida';
  texto: string;
  chamadas: ChamadaFerramenta[];
  /** Goes back untouched as `eco`. */
  conteudo: unknown;
  uso: Omit<UsoTurnoIa, 'chamadas'>;
  /** The provider's own word for why it stopped. Never customer data. */
  motivo: string;
}

/** One model call. */
export type ConversarFn = (args: ConversarArgs) => Promise<RespostaModelo>;

/**
 * A tool said no, with a reason the model can act on ("CEP não encontrado").
 * Anything else a tool throws ends the turn: the model must not talk around a
 * failure of ours.
 */
export class FerramentaRecusouError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FerramentaRecusouError';
  }
}

export interface FerramentaIa {
  descricao: string;
  parametros: Record<string, unknown>;
  encerra: boolean;
  preparar(
    args: unknown,
  ):
    | { ok: true; executar: (sinal: AbortSignal) => Promise<Record<string, unknown>> }
    | { ok: false; erro: string };
}

/**
 * Declares a tool. `executar` gets the arguments already checked. Whatever the
 * tool needs from the conversa (cliente, account, session) comes from the closure
 * around it, never from the arguments: those are the model's.
 */
export function ferramentaIa<S extends z.ZodObject>(def: {
  descricao: string;
  schema: S;
  /** A successful call ends the turn, and the model is not asked again. */
  encerra?: boolean;
  executar: (args: z.output<S>, sinal: AbortSignal) => Promise<Record<string, unknown>>;
}): FerramentaIa {
  const { $schema: _dialeto, ...parametros } = z.toJSONSchema(def.schema, {
    io: 'input',
    target: 'draft-7',
  });
  return {
    descricao: def.descricao,
    parametros,
    encerra: def.encerra ?? false,
    preparar(args) {
      const lidos = def.schema.safeParse(args);
      if (lidos.success) return { ok: true, executar: (sinal) => def.executar(lidos.data, sinal) };
      const erros = lidos.error.issues
        .slice(0, 5)
        .map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message));
      return { ok: false, erro: `Argumentos inválidos. ${erros.join('; ')}` };
    },
  };
}

/**
 * What the turn has spent and called so far. The caller creates it and keeps it,
 * so a turn that throws halfway is still paid for in the log.
 */
export interface RegistroAgente {
  uso: UsoTurnoIa;
  ferramentas: TurnoIa['ferramentas'];
}

export function novoRegistroAgente(): RegistroAgente {
  return {
    uso: { chamadas: 0, tokensEntrada: 0, tokensCache: 0, tokensSaida: 0 },
    ferramentas: [],
  };
}

export type ResultadoAgente =
  | { fim: 'resposta'; texto: string }
  /** A tool with `encerra` ran. */
  | { fim: 'ferramenta'; nome: string; saida: Record<string, unknown> }
  /** No answer. `detalhe` is technical and holds no customer data. */
  | { fim: 'limite' | 'truncada' | 'bloqueada' | 'invalida'; detalhe: string };

export type UsoDeFerramenta = TurnoIa['ferramentas'][number] & {
  args: unknown;
  resposta: ResultadoFerramenta['resposta'];
};

export interface ExecutarAgenteArgs extends Omit<ConversarArgs, 'ferramentas'> {
  conversar: ConversarFn;
  ferramentas: Readonly<Record<string, FerramentaIa>>;
  registro: RegistroAgente;
  /**
   * Sees each call with its arguments and result, for a test page. ⚠️ They hold customer
   * data: a real turn keeps only what `registro` has.
   */
  aoUsar?: (uso: UsoDeFerramenta) => void;
  maxChamadasModelo?: number;
  maxChamadasFerramenta?: number;
}

/** Enough for search → detail → freight → answer, with room for two corrections. */
export const MAX_CHAMADAS_MODELO = 6;
export const MAX_CHAMADAS_FERRAMENTA = 12;

/** What the log shows for a tool the model made up: its own word could be anything. */
export const FERRAMENTA_DESCONHECIDA = 'desconhecida';

/**
 * Waits for a model call, but not past the deadline. The SDK hands the signal only
 * to `fetch`: alone it would sit out up to 4 s between retries, and longer for a
 * token, and then lose the reason of the signal. Giving up is safe because a model
 * call writes nothing. A tool may write, so this is not for tools.
 */
async function ateOPrazo<T>(chamada: Promise<T>, sinal: AbortSignal): Promise<T> {
  let abortar = () => {};
  const prazo = new Promise<never>((_, reject) => {
    abortar = () => {
      reject(sinal.reason as Error);
    };
    sinal.addEventListener('abort', abortar, { once: true });
  });
  try {
    return await Promise.race([chamada, prazo]);
  } finally {
    sinal.removeEventListener('abort', abortar);
  }
}

/**
 * Runs one turn.
 *
 * Throws what the provider or a tool throws, and the reason of `sinal` when it
 * fires: ask `sinal.aborted` to tell a deadline from a failure. No tool starts
 * after the deadline, but one already running is waited for, so a write never
 * lands behind the back of a caller that gave up.
 */
export async function executarAgente({
  conversar,
  ferramentas,
  registro,
  aoUsar,
  maxChamadasModelo = MAX_CHAMADAS_MODELO,
  maxChamadasFerramenta = MAX_CHAMADAS_FERRAMENTA,
  mensagens: anteriores,
  ...pedido
}: ExecutarAgenteArgs): Promise<ResultadoAgente> {
  const { sinal } = pedido;
  const mensagens = [...anteriores];
  const declaradas = Object.entries(ferramentas).map(([nome, f]) => ({
    nome,
    descricao: f.descricao,
    parametros: f.parametros,
  }));
  // `hasOwn`: a model that asks for `toString` must not find one.
  const buscar = (nome: string) =>
    Object.hasOwn(ferramentas, nome) ? ferramentas[nome] : undefined;

  let chamadasFerramenta = 0;
  let repetiu = false;

  for (let rodada = 1; rodada <= maxChamadasModelo; rodada++) {
    sinal.throwIfAborted();
    registro.uso.chamadas++;
    const resposta = await ateOPrazo(
      conversar({ ...pedido, mensagens, ferramentas: declaradas }),
      sinal,
    );
    registro.uso.tokensEntrada += resposta.uso.tokensEntrada;
    registro.uso.tokensCache += resposta.uso.tokensCache;
    registro.uso.tokensSaida += resposta.uso.tokensSaida;

    if (resposta.estado === 'truncada' || resposta.estado === 'bloqueada')
      return { fim: resposta.estado, detalhe: resposta.motivo };

    const { chamadas } = resposta;
    const texto = resposta.texto.trim();
    if (resposta.estado === 'invalida' || (chamadas.length === 0 && texto === '')) {
      // Gemini sometimes writes a broken call or nothing at all. Once is bad luck.
      if (repetiu) return { fim: 'invalida', detalhe: resposta.motivo };
      repetiu = true;
      continue;
    }
    // Text beside a call ("vou verificar…") is not the answer: one bubble per turn.
    if (chamadas.length === 0) return { fim: 'resposta', texto };

    chamadasFerramenta += chamadas.length;
    if (chamadasFerramenta > maxChamadasFerramenta)
      return { fim: 'limite', detalhe: `mais de ${maxChamadasFerramenta} ferramentas` };
    // On the last round nobody would read a result, and the call could be a write.
    const aRodar =
      rodada === maxChamadasModelo ? chamadas.filter((c) => buscar(c.nome)?.encerra) : chamadas;

    const resultados: ResultadoFerramenta[] = [];
    // One at a time: two calls of the same answer may touch the same pedido.
    for (const { id, nome, args } of aRodar) {
      sinal.throwIfAborted();
      const ferramenta = buscar(nome);
      const inicio = performance.now();
      let resultado: ResultadoFerramenta['resposta'] = { ok: false, erro: '' };
      try {
        const pronta = ferramenta?.preparar(args) ?? {
          ok: false,
          erro: 'Esta ferramenta não existe.',
        };
        resultado = pronta.ok ? { ok: true, saida: await pronta.executar(sinal) } : pronta;
      } catch (err) {
        if (!(err instanceof FerramentaRecusouError)) throw err;
        resultado = { ok: false, erro: err.message };
      } finally {
        const uso = {
          nome: ferramenta ? nome : FERRAMENTA_DESCONHECIDA,
          ok: resultado.ok,
          duracaoMs: Math.round(performance.now() - inicio),
        };
        registro.ferramentas.push(uso);
        aoUsar?.({ ...uso, args, resposta: resultado });
      }
      if (ferramenta?.encerra && resultado.ok)
        return { fim: 'ferramenta', nome, saida: resultado.saida };
      resultados.push({ id, nome, resposta: resultado });
    }
    mensagens.push(
      { papel: 'eco', conteudo: resposta.conteudo },
      { papel: 'ferramentas', resultados },
    );
  }
  return { fim: 'limite', detalhe: `sem resposta em ${maxChamadasModelo} chamadas ao modelo` };
}
