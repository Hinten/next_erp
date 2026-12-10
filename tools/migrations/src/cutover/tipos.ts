/**
 * Shared types of the overnight cutover orchestrator (`pnpm --filter
 * @delfrance/migrations cutover`). See `cutover.README.md`.
 *
 * Vocabulary:
 *  - a **passo** (step) is one runbook item, e.g. `historico-estoque-v2`;
 *  - a **sub-execução** (sub-run) is one command inside it: the guard
 *    (dry-run/census), the `--apply`, the convergence check, a probe;
 *  - a **veredito** is what the orchestrator concluded from a sub-run's exit
 *    code, stdout and JSONL — never the exit code alone, because a migration
 *    exits 0 on a census that says BLOQUEIA or STOP.
 */

export type Fase = 'noite' | 'manha' | 'depois';

/**
 * An anticipated failure inside a sub-run (a variable an earlier step should
 * have stored is missing, a tool printed something unreadable). The loop turns
 * it into a `falhou` verdict and moves on; any OTHER exception is a bug and
 * stops the run (root CLAUDE.md rule 6), to be resumed after a look.
 */
export class FalhaDoPassoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FalhaDoPassoError';
  }
}

/** Lifecycle of one sub-run, persisted in `estado.json`. */
export type EstadoSub = 'pendente' | 'rodando' | 'ok' | 'aviso' | 'retido' | 'falhou' | 'pulado';

/** A sub-run in one of these states is finished and is not run again on resume. */
export const ESTADOS_CONCLUIDOS: ReadonlySet<EstadoSub> = new Set(['ok', 'aviso']);

/** Which program a command runs. `node` is the current Node binary. */
export type Programa = 'pnpm' | 'gcloud' | 'firebase' | 'node' | 'git';

/** One argument; a `segredo` is passed to the process but never logged. */
export type Argumento = string | { segredo: string };

export interface Comando {
  programa: Programa;
  args: Argumento[];
  /** `repo` = repository root, `migrations` = `tools/migrations`. */
  cwd: 'repo' | 'migrations';
  /** Extra environment for this command only, on top of the orchestrator's. */
  env?: Record<string, string>;
}

/** What one finished process left behind. */
export interface Saida {
  /** Exit code; `null` when the process was killed (timeout). */
  codigo: number | null;
  /** stdout + stderr, interleaved as they arrived. */
  texto: string;
  /**
   * stdout alone. Machine output (gcloud `--format=json`) is parsed from here:
   * a warning or an update notice on stderr can land after the JSON in
   * `texto` and make it unparseable. The real executor always sets it.
   */
  stdout?: string;
  /** The JSONL path a migration printed on its first line (`→ <path>`), if any. */
  logJsonl: string | null;
  duracaoMs: number;
  /** True when the orchestrator killed it on its timeout. */
  estourouTempo: boolean;
}

/** The orchestrator's conclusion about one sub-run. */
export interface Veredito {
  estado: 'ok' | 'aviso' | 'retido' | 'falhou';
  /** One line for the report. */
  motivo: string;
  /** Extra lines for the report (counts, review lists). */
  detalhes?: string[];
  /**
   * The guard found nothing to do: the remaining sub-runs of this step are
   * marked `pulado` and the step counts as done.
   */
  nadaAFazer?: boolean;
  /** Variables to remember across sub-runs and resumes (e.g. a manifest path). */
  variaveis?: Record<string, string>;
  /** Other step ids this verdict holds (more precise than `dependeDe`). */
  reter?: string[];
}

/** Context every command builder and evaluator receives. */
export interface Contexto {
  /** Values remembered so far: operation names, the export prefix, the manifest. */
  variaveis: Readonly<Record<string, string>>;
}

/** A sub-run that runs one command and judges its output. */
export interface SubComando {
  tipo: 'comando';
  id: string;
  rotulo: string;
  comando: (ctx: Contexto) => Comando;
  avaliar: (saida: Saida, ctx: Contexto) => Veredito | Promise<Veredito>;
  /** Kill it after this many minutes. */
  limiteMin: number;
  /** Retry on transient network errors. Default true (every script is idempotent). */
  retentavel?: boolean;
}

/**
 * A sub-run that polls a long-running operation (export, import, STS) whose
 * name an earlier sub-run stored in `variaveis[variavelOperacao]`. A resume
 * re-polls the same operation: it never starts a second import.
 */
export interface SubEspera {
  tipo: 'espera';
  id: string;
  rotulo: string;
  variavelOperacao: string;
  consultar: (operacao: string, ctx: Contexto) => Comando;
  /** Reads one poll's output. */
  ler: (saida: Saida) => { fim: false; progresso?: string } | { fim: true; veredito: Veredito };
  intervaloS: number;
  limiteMin: number;
}

/** What an in-process sub-run may use besides the variables. */
export interface ContextoInterno extends Contexto {
  /** Run a command through the orchestrator's executor (tee'd to this sub-run's log). */
  rodar: (comando: Comando, limiteMin: number) => Promise<Saida>;
  /** 1 on the first attempt; > 1 when a crash or a failure is being retried. */
  tentativa: number;
  /** Append a line to this sub-run's log and the console. */
  anotar: (linha: string) => void;
  /** Wait before a retry (the loop's own clock, instant in tests). */
  esperar: (ms: number) => Promise<void>;
}

/**
 * A sub-run that runs in-process: counting Auth users, or STARTING a long
 * operation idempotently (on a retry it first looks for the operation an
 * earlier attempt may have started, so a crash never launches a second import).
 */
export interface SubInterno {
  tipo: 'interno';
  id: string;
  rotulo: string;
  executar: (ctx: ContextoInterno) => Promise<Veredito>;
}

export type SubExecucao = SubComando | SubEspera | SubInterno;

export interface Passo {
  id: string;
  fase: Fase;
  titulo: string;
  /** Issue / guide step this comes from, for the report. */
  referencia: string;
  /** Rehearsal wall clock for the whole step, in minutes (for `--simular` and the report). */
  estimativaMin: number;
  /** The share of `estimativaMin` spent by the convergence check (dropped by `pularConferencia`). */
  estimativaConferenciaMin?: number;
  /**
   * When this step ends `falhou` or `retido`, stop the whole phase: every later
   * step depends on it (the import, the index probe).
   */
  critico?: boolean;
  /** Step ids that must be `ok`/`aviso` before this one runs. */
  dependeDe?: string[];
  /** Why the step does not run with this config (`undefined` = it runs). */
  pularPorque?: string;
  /**
   * Once this sub-run has been attempted, `--refazer` keeps every sub-run
   * before it (WhatsApp: never a second manifest over written copies).
   */
  naoRefazerAntesDe?: string;
  subs: SubExecucao[];
}

/** One sub-run's persisted record. */
export interface RegistroSub {
  estado: EstadoSub;
  tentativas: number;
  inicio?: string;
  fim?: string;
  duracaoMs?: number;
  codigo?: number | null;
  /** The JSONL the migration wrote. */
  logJsonl?: string | null;
  /** Where the orchestrator tee'd the process output. */
  saida?: string;
  motivo?: string;
  detalhes?: string[];
  reter?: string[];
}

export interface ArquivoEstado {
  versao: 1;
  projeto: string;
  criadoEm: string;
  atualizadoEm: string;
  variaveis: Record<string, string>;
  /** Keyed by `<passo>/<sub>`. */
  subs: Record<string, RegistroSub>;
}
