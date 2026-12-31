import { custoUsd } from '@delfrance/ai';
import type { ConversarFn } from '@delfrance/ai/admin';
import { novaMemoriaDoTurno } from '@delfrance/data/admin/atendimento-ia';
import {
  MOTIVO_TRANSFERENCIA_IA,
  type MensagemDeTurnoIa,
  type PromptAtendimentoIa,
  type UsoTurnoIa,
} from '@delfrance/schemas';
import { ConfigIaRecusadaError, IaIndisponivelError } from '../../lib/ia/config';
import { falhaDoProvedor } from '../../lib/ia/falhas';
import {
  gerarTurno,
  novoRegistroTurno,
  type GerarTurnoArgs,
  type ResultadoTurno,
} from '../../lib/ia/turno';
import { conferirPasso, type Caso, type Falha } from './conferir';
import { abrirLoja, AGORA } from './loja';

/** What is being compared: the same cases run once for each. */
export interface Variante {
  modelo: string;
  config: GerarTurnoArgs['config'];
  prompt: PromptAtendimentoIa;
}

export interface TurnoMedido {
  resultado: ResultadoTurno;
  ferramentas: string[];
  recusadas: number;
  uso: UsoTurnoIa;
  duracaoMs: number;
}

/** One conversation of one case. */
export interface Rodada {
  caso: Caso;
  mensagens: MensagemDeTurnoIa[];
  turnos: TurnoMedido[];
  falhas: Falha[];
  /** Google did not answer, even after waiting: it says nothing about the variant. */
  semResposta: string | null;
}

export interface Deps {
  conversar: ConversarFn;
  esperar?: (ms: number) => Promise<void>;
  prazoMs?: number;
}

const PRAZO_DO_TURNO_MS = 90_000;
/** Between tries, when Google is busy. */
const ESPERAS_MS = [5_000, 20_000, 60_000];
const CONVERSAS_EM_VOO = 6;

const esperarDeVerdade = (ms: number) => new Promise<void>((pronto) => setTimeout(pronto, ms));

type Contexto = Deps & {
  /** Everything Google charged, of the conversations started again too. */
  gastos: Pick<TurnoMedido, 'uso'>[];
};

/** A shop of its own, so that nothing one conversation confirms is seen by another. */
async function conversa(
  caso: Caso,
  variante: Variante,
  { conversar, prazoMs = PRAZO_DO_TURNO_MS, gastos }: Contexto,
): Promise<Rodada> {
  const loja = abrirLoja();
  const rodada: Rodada = {
    caso,
    mensagens: [...(caso.historico ?? [])],
    turnos: [],
    falhas: [],
    semResposta: null,
  };
  let leuPedidos = false;
  for (const passo of caso.passos) {
    rodada.mensagens.push(...passo.cliente.map((texto) => ({ de: 'cliente' as const, texto })));
    const textosDoCliente = rodada.mensagens.filter((m) => m.de === 'cliente').map((m) => m.texto);
    const memoria = novaMemoriaDoTurno();
    const registro = novoRegistroTurno();
    const sinal = AbortSignal.timeout(prazoMs);
    const inicio = performance.now();
    let resultado: ResultadoTurno;
    try {
      resultado = await gerarTurno({
        ...variante,
        conversar,
        ferramentas: loja.ferramentas(memoria, textosDoCliente),
        memoria,
        mensagens: rodada.mensagens,
        agora: AGORA,
        sinal,
        registro,
      });
    } catch (err) {
      if (!sinal.aborted) {
        const falha = falhaDoProvedor(err, sinal) ?? err;
        // ⚠️ What an earlier turn did wrong is known already. Starting again would erase it.
        if (falha instanceof IaIndisponivelError && rodada.falhas.length > 0) return rodada;
        throw falha;
      }
      // Too slow is a fact about the variant: with customers, this turn ends with a person.
      resultado = {
        fim: 'transferir',
        motivo: MOTIVO_TRANSFERENCIA_IA.falhaTecnica,
        resumo: null,
        detalhe: `demorou mais de ${prazoMs / 1000} s`,
      };
    } finally {
      gastos.push(registro.agente);
    }
    const ferramentas = registro.agente.ferramentas.filter((f) => f.ok).map((f) => f.nome);
    leuPedidos ||= ferramentas.includes('buscar_pedidos');
    rodada.turnos.push({
      resultado,
      ferramentas,
      recusadas: registro.recusadas.length,
      uso: registro.agente.uso,
      duracaoMs: performance.now() - inicio,
    });
    rodada.falhas.push(
      ...conferirPasso(passo, { resultado, ferramentas, textosDoCliente, leuPedidos }),
    );
    if (resultado.fim === 'transferir') break;
    rodada.mensagens.push({ de: 'loja', texto: resultado.texto });
  }
  return rodada;
}

async function comEspera(caso: Caso, variante: Variante, contexto: Contexto): Promise<Rodada> {
  const { esperar = esperarDeVerdade } = contexto;
  for (let tentativa = 0; ; tentativa++) {
    try {
      return await conversa(caso, variante, contexto);
    } catch (err) {
      if (!(err instanceof IaIndisponivelError)) throw err;
      const ms = ESPERAS_MS[tentativa];
      if (ms === undefined)
        return { caso, mensagens: [], turnos: [], falhas: [], semResposta: err.message };
      await esperar(ms);
    }
  }
}

export interface ResultadoDaVariante {
  variante: Variante;
  /** Why it stopped halfway: Google refuses these settings, or `erro`. */
  interrompida: string | null;
  /** What nobody expected. Handed back, not thrown: what was paid for is reported first. */
  erro: { causa: unknown } | null;
  rodadas: Rodada[];
  /** The whole bill, in tokens. */
  gasto: UsoTurnoIa;
}

/** Every case, `repetir` times: a model does not write the same answer twice. */
export async function rodarVariante(
  variante: Variante,
  casos: readonly Caso[],
  repetir: number,
  deps: Deps,
): Promise<ResultadoDaVariante> {
  const fila = Array.from({ length: repetir }, () => casos).flat();
  const rodadas: Rodada[] = [];
  const gastos: Contexto['gastos'] = [];
  let interrompida: string | null = null;
  let erro: ResultadoDaVariante['erro'] = null;
  let proxima = 0;
  await Promise.all(
    Array.from({ length: CONVERSAS_EM_VOO }, async () => {
      while (interrompida === null && proxima < fila.length) {
        const posicao = proxima++;
        try {
          rodadas[posicao] = await comEspera(fila[posicao]!, variante, { ...deps, gastos });
        } catch (err) {
          if (!(err instanceof ConfigIaRecusadaError)) erro ??= { causa: err };
          interrompida ??= err instanceof ConfigIaRecusadaError ? err.message : `erro: ${err}`;
        }
      }
    }),
  );
  return {
    variante,
    interrompida,
    erro,
    rodadas: rodadas.filter((r) => r !== undefined),
    gasto: somarUso(gastos),
  };
}

export const somarUso = (turnos: readonly Pick<TurnoMedido, 'uso'>[]): UsoTurnoIa => {
  const total: UsoTurnoIa = { chamadas: 0, tokensEntrada: 0, tokensCache: 0, tokensSaida: 0 };
  for (const { uso } of turnos)
    for (const campo of Object.keys(total) as (keyof UsoTurnoIa)[]) total[campo] += uso[campo];
  return total;
};

/** What one turn sends, at the most: rules, prompt, tools and a few calls. */
const TOKENS_DE_ENTRADA = 15_000;
const CHAMADAS_POR_TURNO = 3;

/** On the high side, or null for a model whose price is not known. */
export const custoPrevistoUsd = (
  { modelo, config }: Pick<Variante, 'modelo' | 'config'>,
  turnos: number,
): number | null =>
  custoUsd(modelo, {
    tokensEntrada: TOKENS_DE_ENTRADA * turnos,
    tokensCache: 0,
    tokensSaida: config.maxOutputTokens * CHAMADAS_POR_TURNO * turnos,
  });
