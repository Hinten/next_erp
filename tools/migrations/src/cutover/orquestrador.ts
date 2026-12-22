import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { comRegistro, comVariaveis, prepararRetomada, registroDe } from './estado';
import { erroTransitorio } from './guardas';
import type { Executor } from './executar';
import type {
  ArquivoEstado,
  Contexto,
  EstadoSub,
  Passo,
  RegistroSub,
  Saida,
  SubComando,
  SubEspera,
  SubExecucao,
  Veredito,
} from './tipos';
import { ESTADOS_CONCLUIDOS, FalhaDoPassoError } from './tipos';

/**
 * The loop. Strictly ONE sub-run at a time — that alone honours every
 * "never two produtos/pedidos writers at once" rule in the runbooks.
 *
 * After every state change it calls `persistir`, so a crash at any point
 * resumes from the last finished sub-run (see `estado.ts` for the rules).
 */

export interface DependenciasLoop {
  executor: Executor;
  /** Folder for the per-sub-run output logs. */
  dirSaidas: string;
  persistir: (estado: ArquivoEstado) => void;
  log: (linha: string) => void;
  dormir: (ms: number) => Promise<void>;
  agora: () => Date;
  /** Retries of a transient failure (default 2). */
  retentativas?: number;
  /** Base backoff between retries in ms (default 30 s × attempt). */
  esperaRetentativaMs?: number;
}

export interface ResultadoFase {
  estado: ArquivoEstado;
  /** Set when a critical step did not finish and the phase stopped there. */
  paradoEm: string | null;
}

export type EstadoPasso = EstadoSub;

/** Pure: one step's status, derived from its sub-runs. */
export function estadoDoPasso(estado: ArquivoEstado, passo: Passo): EstadoPasso {
  // A step the config skips is never "done", even with no sub-runs to record:
  // a dependant must see it as skipped, and so must the report.
  if (passo.pularPorque !== undefined) return 'pulado';
  const registros = passo.subs.map((s) => registroDe(estado, passo.id, s.id).estado);
  if (registros.includes('rodando')) return 'rodando';
  if (registros.includes('falhou')) return 'falhou';
  if (registros.includes('retido')) return 'retido';
  if (registros.every((r) => ESTADOS_CONCLUIDOS.has(r))) {
    return registros.includes('aviso') ? 'aviso' : 'ok';
  }
  if (registros.every((r) => r === 'pulado')) return 'pulado';
  return 'pendente';
}

export function passoConcluido(estado: ArquivoEstado, passo: Passo): boolean {
  return ESTADOS_CONCLUIDOS.has(estadoDoPasso(estado, passo));
}

/**
 * Pure: why `passo` cannot run now, or `null`. `todos` is EVERY step of every
 * phase, so a morning step can depend on a night one.
 */
export function motivoDeBloqueio(
  estado: ArquivoEstado,
  passo: Passo,
  todos: readonly Passo[],
): string | null {
  for (const id of passo.dependeDe ?? []) {
    const dependencia = todos.find((p) => p.id === id);
    if (dependencia === undefined) return `dependência desconhecida: ${id}`;
    if (!passoConcluido(estado, dependencia)) {
      return `depende de ${id} (${estadoDoPasso(estado, dependencia)})`;
    }
  }
  for (const [chave, registro] of Object.entries(estado.subs)) {
    const vigente =
      registro.estado === 'ok' || registro.estado === 'aviso' || registro.estado === 'retido';
    if (vigente && registro.reter?.includes(passo.id) === true) {
      return `retido por ${chave.split('/')[0]}: ${registro.motivo ?? ''}`.trim();
    }
  }
  return null;
}

function marcarRestantes(
  estado: ArquivoEstado,
  passo: Passo,
  aPartirDe: number,
  patch: Partial<RegistroSub>,
  agora: Date,
): ArquivoEstado {
  let novo = estado;
  for (const sub of passo.subs.slice(aPartirDe)) {
    const atual = registroDe(novo, passo.id, sub.id);
    if (ESTADOS_CONCLUIDOS.has(atual.estado)) continue;
    novo = comRegistro(novo, passo.id, sub.id, patch, agora);
  }
  return novo;
}

function anotarArquivo(arquivo: string, linha: string): void {
  mkdirSync(dirname(arquivo), { recursive: true });
  appendFileSync(arquivo, `${linha}\n`, 'utf8');
}

async function executarComando(
  sub: SubComando,
  ctx: Contexto,
  arquivo: string,
  deps: DependenciasLoop,
): Promise<{ veredito: Veredito; saida: Saida | null }> {
  const maximo = sub.retentavel === false ? 0 : (deps.retentativas ?? 2);
  const base = deps.esperaRetentativaMs ?? 30_000;
  let saida: Saida | null = null;
  let veredito: Veredito = { estado: 'falhou', motivo: 'não executado' };
  for (let tentativa = 0; tentativa <= maximo; tentativa += 1) {
    if (tentativa > 0) {
      deps.log(`   ↻ erro transitório — nova tentativa ${tentativa}/${maximo}`);
      anotarArquivo(arquivo, `\n# nova tentativa ${tentativa}/${maximo} (erro transitório)\n`);
      await deps.dormir(base * tentativa);
    }
    saida = await deps.executor.rodar(sub.comando(ctx), arquivo, sub.limiteMin);
    veredito = await sub.avaliar(saida, ctx);
    const transitorio =
      veredito.estado === 'falhou' && !saida.estourouTempo && erroTransitorio(saida.texto);
    if (!transitorio) break;
  }
  return { veredito, saida };
}

async function executarEspera(
  sub: SubEspera,
  ctx: Contexto,
  arquivo: string,
  deps: DependenciasLoop,
): Promise<Veredito> {
  const operacao = ctx.variaveis[sub.variavelOperacao];
  if (operacao === undefined || operacao === '') {
    return {
      estado: 'falhou',
      motivo: `operação não registrada (${sub.variavelOperacao}); o passo que a inicia não terminou`,
    };
  }
  const limite = deps.agora().getTime() + sub.limiteMin * 60_000;
  let falhasSeguidas = 0;
  let ultimoProgresso = '';
  for (;;) {
    const saida = await deps.executor.rodar(sub.consultar(operacao, ctx), arquivo, 5);
    if (saida.codigo !== 0) {
      falhasSeguidas += 1;
      if (falhasSeguidas >= 5) {
        return {
          estado: 'falhou',
          motivo: `consulta da operação falhou ${falhasSeguidas}× seguidas`,
          detalhes: [operacao],
        };
      }
    } else {
      falhasSeguidas = 0;
      const lido = sub.ler(saida);
      if (lido.fim) return lido.veredito;
      if (lido.progresso !== undefined && lido.progresso !== ultimoProgresso) {
        ultimoProgresso = lido.progresso;
        deps.log(`   … ${lido.progresso}`);
      }
    }
    if (deps.agora().getTime() > limite) {
      return {
        estado: 'falhou',
        motivo: `a operação não terminou em ${sub.limiteMin} min (ela continua no Google; retome para voltar a esperar)`,
        detalhes: [operacao],
      };
    }
    await deps.dormir(sub.intervaloS * 1000);
  }
}

async function executarSub(
  sub: SubExecucao,
  passo: Passo,
  estado: ArquivoEstado,
  deps: DependenciasLoop,
): Promise<{ veredito: Veredito; saida: Saida | null; arquivo: string }> {
  const arquivo = join(deps.dirSaidas, `${passo.id}--${sub.id}.log`);
  try {
    return await executarSubSemProtecao(sub, passo, estado, deps, arquivo);
  } catch (err) {
    // Anticipated failures only: a missing variable, unreadable tool output.
    if (err instanceof FalhaDoPassoError || err instanceof SyntaxError) {
      anotarArquivo(arquivo, `\n# ${err.name}: ${err.message}`);
      return {
        veredito: { estado: 'falhou', motivo: `${err.name}: ${err.message}` },
        saida: null,
        arquivo,
      };
    }
    throw err;
  }
}

async function executarSubSemProtecao(
  sub: SubExecucao,
  passo: Passo,
  estado: ArquivoEstado,
  deps: DependenciasLoop,
  arquivo: string,
): Promise<{ veredito: Veredito; saida: Saida | null; arquivo: string }> {
  const ctx: Contexto = { variaveis: estado.variaveis };
  if (sub.tipo === 'comando') {
    const { veredito, saida } = await executarComando(sub, ctx, arquivo, deps);
    return { veredito, saida, arquivo };
  }
  if (sub.tipo === 'espera') {
    return { veredito: await executarEspera(sub, ctx, arquivo, deps), saida: null, arquivo };
  }
  const tentativa = registroDe(estado, passo.id, sub.id).tentativas;
  const veredito = await sub.executar({
    variaveis: estado.variaveis,
    tentativa,
    rodar: (comando, limiteMin) => deps.executor.rodar(comando, arquivo, limiteMin),
    anotar: (linha) => {
      anotarArquivo(arquivo, linha);
      deps.log(`   ${linha}`);
    },
    esperar: (ms) => deps.dormir(ms),
  });
  return { veredito, saida: null, arquivo };
}

function formatarDuracao(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m${String(r).padStart(2, '0')}s`;
  return `${r}s`;
}
export { formatarDuracao };

/**
 * Run `passos` (one phase, in order) against `estadoEntrada`, resuming from
 * whatever already finished. `todos` is every step of every phase, for
 * cross-phase dependencies.
 */
export async function rodarPassos(
  passos: readonly Passo[],
  todos: readonly Passo[],
  estadoEntrada: ArquivoEstado,
  deps: DependenciasLoop,
): Promise<ResultadoFase> {
  let estado = prepararRetomada(estadoEntrada);
  const salvar = (novo: ArquivoEstado): void => {
    estado = novo;
    deps.persistir(estado);
  };
  salvar(estado);

  for (const passo of passos) {
    const situacao = estadoDoPasso(estado, passo);
    if (situacao === 'ok' || situacao === 'aviso') continue;
    if (situacao === 'retido') {
      deps.log(`■ ${passo.id}: retido — rode com --refazer ${passo.id} depois de resolver`);
      if (passo.critico === true) return { estado, paradoEm: passo.id };
      continue;
    }

    const pular = passo.pularPorque ?? motivoDeBloqueio(estado, passo, todos);
    if (pular !== null && pular !== undefined) {
      deps.log(`○ ${passo.id}: pulado — ${pular}`);
      salvar(marcarRestantes(estado, passo, 0, { estado: 'pulado', motivo: pular }, deps.agora()));
      if (passo.critico === true && passo.pularPorque === undefined) {
        return { estado, paradoEm: passo.id };
      }
      continue;
    }

    deps.log(`▶ ${passo.id} — ${passo.titulo} (ensaio: ~${passo.estimativaMin} min)`);
    for (const [indice, sub] of passo.subs.entries()) {
      const registro = registroDe(estado, passo.id, sub.id);
      if (ESTADOS_CONCLUIDOS.has(registro.estado)) continue;

      const inicio = deps.agora();
      salvar(
        comRegistro(
          estado,
          passo.id,
          sub.id,
          {
            estado: 'rodando',
            tentativas: registro.tentativas + 1,
            inicio: inicio.toISOString(),
            fim: undefined,
            motivo: undefined,
            detalhes: undefined,
            reter: undefined,
          },
          inicio,
        ),
      );
      deps.log(`  · ${sub.rotulo}`);
      const { veredito, saida, arquivo } = await executarSub(sub, passo, estado, deps);
      const fim = deps.agora();
      if (veredito.variaveis !== undefined) {
        salvar(comVariaveis(estado, veredito.variaveis, fim));
      }
      salvar(
        comRegistro(
          estado,
          passo.id,
          sub.id,
          {
            estado: veredito.estado,
            fim: fim.toISOString(),
            duracaoMs: fim.getTime() - inicio.getTime(),
            codigo: saida?.codigo,
            logJsonl: saida?.logJsonl ?? null,
            saida: arquivo,
            motivo: veredito.motivo,
            detalhes: veredito.detalhes,
            reter: veredito.reter,
          },
          fim,
        ),
      );
      const simbolo = { ok: '✓', aviso: '⚠', retido: '■', falhou: '✗' }[veredito.estado];
      deps.log(
        `    ${simbolo} ${veredito.estado} — ${veredito.motivo} (${formatarDuracao(fim.getTime() - inicio.getTime())})`,
      );

      if (veredito.estado === 'ok' || veredito.estado === 'aviso') {
        if (veredito.nadaAFazer === true) {
          salvar(
            marcarRestantes(
              estado,
              passo,
              indice + 1,
              { estado: 'ok', motivo: `dispensado: ${veredito.motivo}` },
              fim,
            ),
          );
          break;
        }
        continue;
      }
      salvar(
        marcarRestantes(
          estado,
          passo,
          indice + 1,
          { estado: 'pulado', motivo: `não roda: ${sub.id} terminou ${veredito.estado}` },
          fim,
        ),
      );
      break;
    }

    if (passo.critico === true && !passoConcluido(estado, passo)) {
      deps.log(`■ ${passo.id} é crítico e não terminou — a fase para aqui.`);
      return { estado, paradoEm: passo.id };
    }
  }
  return { estado, paradoEm: null };
}
