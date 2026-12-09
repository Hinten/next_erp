import { percentil } from '../2026-12-medir-caminhadas-pedidos/medicao';
import { MigrationArgError } from '../runner';

/**
 * The decisions of `medir:censo-whatsapp` (`medirCenso.ts`): which steps run, how
 * one is timed, and when the probe stops. No Firestore here, so all of it is
 * tested with a fake call.
 */

/** Documents in flight the ladder tries, after the 32 the census used until 2026-12-08. */
export const LARGURAS_PADRAO = [64, 128, 256, 512] as const;
export const LARGURA_BASE = 32;
export const JANELA_PADRAO_S = 20;
/** The Admin SDK opens one client (one gRPC channel) per 100 requests in flight. */
export const CHAMADAS_POR_CANAL_SDK = 100;
/** The "many channels" comparison. */
export const CHAMADAS_POR_CANAL_ABERTO = 16;
/** A request shape replaces the plain one in the ladder only when clearly faster. */
export const GANHO_MINIMO = 1.5;
/** More failed calls than this share of a step ends the probe. */
export const TAXA_DE_ERRO_MAXIMA = 0.02;

const DEADLINE_EXCEEDED = 4;
const RESOURCE_EXHAUSTED = 8;
/** Counted and judged by the rate above. Any other code refuses the step. */
const TRANSITORIOS: ReadonlySet<number> = new Set([DEADLINE_EXCEEDED, 13, 14]);

export const FORMAS = ['sdk', 'simples', 'pagina-1', 'leitura-passada'] as const;
/**
 * How the subcollections of one document are listed.
 * - `sdk`: `DocumentReference.listCollections()`, what the census calls.
 *   gax retries RESOURCE_EXHAUSTED inside it, so throttling looks like latency.
 * - `simples`: the same RPC on a raw client, no retry.
 * - `pagina-1`: the same with `pageSize: 1` ("is there any?").
 * - `leitura-passada`: the same with a `readTime` about a minute old.
 */
export type Forma = (typeof FORMAS)[number];
export type Ordem = 'por-chave' | 'espalhada';

export interface Degrau {
  forma: Forma;
  largura: number;
  canais: number;
  ordem: Ordem;
  rampaMs: number;
  janelaMs: number;
}

export interface Medida {
  degrau: Degrau;
  /** Calls started, ramp and drain included: what is billed. */
  chamadas: number;
  /** Successful calls that ended inside the window. */
  naJanela: number;
  /** Window actually measured: shorter than asked when the step ended early. */
  janelaMs: number;
  porSegundo: number;
  p50: number | null;
  p95: number | null;
  /** First successful answer, from the start of the step. */
  primeiraMs: number | null;
  erros: ReadonlyMap<number, number>;
  /** Documents that do have a subcollection. */
  comFilhos: number;
  /** A non-transient refusal (`code message`), which ended the step. */
  recusa: string | null;
  acabouAmostra: boolean;
}

export interface OpcoesCenso {
  projectId: string;
  serviceAccountPath: string | undefined;
  larguras: readonly number[];
  janelaMs: number;
}

const FLAGS = ['project', 'service-account', 'larguras', 'segundos'] as const;

/** Strict: an unknown flag is refused, and there is no write mode to ask for. */
export function lerArgsCenso(argv: readonly string[]): OpcoesCenso {
  const valores = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const token = argv[i] ?? '';
    const nome = FLAGS.find((f) => token === `--${f}`);
    if (nome === undefined)
      throw new MigrationArgError(
        `unknown argument "${token}"; known flags: ${FLAGS.map((f) => `--${f}`).join(' ')}. ` +
          'This probe only reads.',
      );
    const valor = argv[i + 1];
    if (valor === undefined || valor.trim() === '' || valor.startsWith('--'))
      throw new MigrationArgError(`${token} requires a value.`);
    if (valores.has(nome)) throw new MigrationArgError(`${token} given more than once.`);
    valores.set(nome, valor);
  }
  const projectId = valores.get('project');
  if (projectId === undefined)
    throw new MigrationArgError(
      '--project <id> is required (never inferred from the environment).',
    );
  const larguras = (valores.get('larguras') ?? LARGURAS_PADRAO.join(',')).split(',').map(Number);
  larguras.forEach((n, i) => {
    if (!Number.isInteger(n) || n < 1 || n > 2048 || (i > 0 && n <= larguras[i - 1]!))
      throw new MigrationArgError('--larguras must be increasing integers from 1 to 2048.');
  });
  const segundos = Number(valores.get('segundos') ?? JANELA_PADRAO_S);
  if (!Number.isInteger(segundos) || segundos < 5 || segundos > 300)
    throw new MigrationArgError('--segundos must be an integer from 5 to 300.');
  return {
    projectId,
    serviceAccountPath: valores.get('service-account'),
    larguras,
    janelaMs: segundos * 1000,
  };
}

/** `n` items evenly spaced over `itens`, the first one included. */
export function espacados<T>(itens: readonly T[], n: number): T[] {
  if (itens.length <= n) return [...itens];
  return Array.from({ length: n }, (_, i) => itens[Math.floor((i * itens.length) / n)]!);
}

export interface Amostra {
  /** Contiguous keys, the order the census visits them in. */
  porChave: string[];
  /** Neighbours come from different pages. */
  espalhada: string[];
}

/** Two disjoint samples from key pages that may overlap: every path appears once. */
export function montarAmostra(paginas: ReadonlyArray<readonly string[]>): Amostra {
  const vistos = new Set<string>();
  const porChave: string[] = [];
  const restos: string[][] = [];
  for (const pagina of paginas) {
    const novos = pagina.filter((p) => !vistos.has(p));
    for (const p of novos) vistos.add(p);
    const corte = Math.ceil(novos.length * 0.75);
    for (const p of novos.slice(0, corte)) porChave.push(p);
    restos.push(novos.slice(corte));
  }
  const espalhada: string[] = [];
  const maior = restos.reduce((m, r) => Math.max(m, r.length), 0);
  for (let i = 0; i < maior; i += 1)
    for (const resto of restos) if (i < resto.length) espalhada.push(resto[i]!);
  return { porChave, espalhada };
}

/** True when the document has at least one subcollection. */
export type Chamada = (caminho: string, indice: number) => Promise<boolean>;

export interface Relogio {
  agora(): number;
  esperar(ms: number): Promise<void>;
}
export const RELOGIO: Relogio = {
  agora: () => performance.now(),
  esperar: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/**
 * One step: `largura` workers started evenly over the ramp, each taking the next
 * document until the window closes. Waits for every call in flight, so two steps
 * never overlap. An error `codigoDe` does not recognise is rethrown (rule 6).
 */
export async function medirDegrau(
  degrau: Degrau,
  proximo: () => string | undefined,
  chamar: Chamada,
  codigoDe: (err: unknown) => { code: number; message: string } | null,
  relogio: Relogio = RELOGIO,
): Promise<Medida> {
  const inicio = relogio.agora();
  const abre = inicio + degrau.rampaMs;
  const fecha = abre + degrau.janelaMs;
  const latencias: number[] = [];
  const erros = new Map<number, number>();
  let chamadas = 0;
  let comFilhos = 0;
  let primeiraMs: number | null = null;
  let recusa: string | null = null;
  let acabouAmostra = false;
  let interrompidoEm: number | null = null;
  const parar = (): void => {
    interrompidoEm ??= relogio.agora();
  };

  async function trabalhador(i: number): Promise<void> {
    if (i > 0) await relogio.esperar((degrau.rampaMs * i) / degrau.largura);
    while (interrompidoEm === null && relogio.agora() < fecha) {
      const caminho = proximo();
      if (caminho === undefined) {
        acabouAmostra = true;
        parar();
        return;
      }
      const indice = chamadas;
      chamadas += 1;
      const t0 = relogio.agora();
      try {
        if (await chamar(caminho, indice)) comFilhos += 1;
        const fim = relogio.agora();
        primeiraMs ??= fim - inicio;
        if (fim >= abre && fim < fecha && (interrompidoEm === null || fim <= interrompidoEm))
          latencias.push(fim - t0);
      } catch (err) {
        const conhecido = codigoDe(err);
        if (conhecido === null) {
          parar();
          throw err;
        }
        erros.set(conhecido.code, (erros.get(conhecido.code) ?? 0) + 1);
        if (TRANSITORIOS.has(conhecido.code)) continue;
        if (conhecido.code !== RESOURCE_EXHAUSTED)
          recusa ??= `${conhecido.code} ${conhecido.message}`;
        parar();
      }
    }
  }

  await Promise.all(Array.from({ length: degrau.largura }, (_, i) => trabalhador(i)));
  const janelaMs = Math.max(0, Math.min(interrompidoEm ?? fecha, fecha) - abre);
  return {
    degrau,
    chamadas,
    naJanela: latencias.length,
    janelaMs,
    porSegundo: janelaMs > 0 ? latencias.length / (janelaMs / 1000) : 0,
    p50: percentil(latencias, 50),
    p95: percentil(latencias, 95),
    primeiraMs,
    erros,
    comFilhos,
    recusa,
    acabouAmostra,
  };
}

/** Why the probe must stop after this step, or null. */
export function motivoDeParada(m: Medida): string | null {
  if (m.erros.has(RESOURCE_EXHAUSTED)) return 'RESOURCE_EXHAUSTED';
  if (m.recusa !== null) return `refused: ${m.recusa}`;
  const total = [...m.erros.values()].reduce((a, b) => a + b, 0);
  if (m.chamadas > 0 && total / m.chamadas > TAXA_DE_ERRO_MAXIMA)
    return `${total} of ${m.chamadas} calls failed`;
  if (m.acabouAmostra) return 'sample exhausted';
  return null;
}

/** Fastest shape, or `simples` unless the winner is {@link GANHO_MINIMO}× faster. */
export function escolherForma(medidas: readonly Medida[]): Forma {
  const simples = medidas.find((m) => m.degrau.forma === 'simples');
  let melhor: Medida | undefined;
  for (const m of medidas) {
    if (m.degrau.forma === 'sdk' || m.degrau.forma === 'simples') continue;
    if (motivoDeParada(m) !== null) continue;
    if (melhor === undefined || m.porSegundo > melhor.porSegundo) melhor = m;
  }
  if (simples === undefined || melhor === undefined) return 'simples';
  return melhor.porSegundo > 0 && melhor.porSegundo >= simples.porSegundo * GANHO_MINIMO
    ? melhor.degrau.forma
    : 'simples';
}

export interface Resultado {
  medidas: Medida[];
  parada: string | null;
}

/**
 * Four request shapes at the current width, the width ladder with the winner,
 * then the best width again with many channels, and again with spread keys. Any
 * stop reason ends the run, except a refused optional shape, which is skipped.
 */
export async function rodarSonda(
  opcoes: Pick<OpcoesCenso, 'larguras' | 'janelaMs'>,
  medir: (degrau: Degrau) => Promise<Medida>,
): Promise<Resultado> {
  const medidas: Medida[] = [];
  const degrau = (forma: Forma, largura: number, outros: Partial<Degrau> = {}): Degrau => ({
    forma,
    largura,
    canais: Math.ceil(largura / CHAMADAS_POR_CANAL_SDK),
    ordem: 'por-chave',
    rampaMs: 5_000,
    janelaMs: opcoes.janelaMs,
    ...outros,
  });
  const passo = async (d: Degrau): Promise<{ medida: Medida; parada: string | null }> => {
    const medida = await medir(d);
    medidas.push(medida);
    return { medida, parada: motivoDeParada(medida) };
  };

  for (const forma of FORMAS) {
    // On 2026-12-08 nothing had come back after 15 s: the first step ramps longer.
    const r = await passo(degrau(forma, LARGURA_BASE, forma === 'sdk' ? { rampaMs: 20_000 } : {}));
    const opcional = forma === 'pagina-1' || forma === 'leitura-passada';
    // Quota always stops the run, even when concurrent calls were also refused.
    const pulavel = opcional && r.medida.recusa !== null && !r.medida.erros.has(RESOURCE_EXHAUSTED);
    if (r.parada !== null && !pulavel) return { medidas, parada: r.parada };
  }
  const forma = escolherForma(medidas);
  let melhor = medidas.find((m) => m.degrau.forma === forma)!;
  let parada: string | null = null;
  for (const largura of opcoes.larguras) {
    const r = await passo(degrau(forma, largura));
    parada = r.parada;
    if (parada !== null) break;
    if (r.medida.porSegundo > melhor.porSegundo) melhor = r.medida;
  }
  if (parada !== null) return { medidas, parada };
  const largura = melhor.degrau.largura;
  const canais = Math.ceil(largura / CHAMADAS_POR_CANAL_ABERTO);
  for (const ordem of ['por-chave', 'espalhada'] as const) {
    const r = await passo(degrau(forma, largura, { canais, ordem }));
    if (r.parada !== null) return { medidas, parada: r.parada };
  }
  return { medidas, parada: null };
}
