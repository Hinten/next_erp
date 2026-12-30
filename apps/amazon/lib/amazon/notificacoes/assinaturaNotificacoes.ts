/**
 * W5 — the SQS destination and the order-notification subscription of ONE
 * conta: what `pnpm notificacoes:assinar` (`scripts/notificacoes-assinar.ts`)
 * runs. The script is thin (argv, the project check, the printing, the
 * evidence file); every decision is here, so it is tested.
 *
 * Master plan §4.26: `createDestination` / `createSubscription` are W5,
 * "manual, by a person", read back with `getSubscription`. A dry run by
 * default; `--apply` creates what is missing, through the write engine's
 * MANUAL entry (`core/escrita.ts`: no valve — the person's `--apply` is the
 * gate). Nothing here writes Firestore; the only Firestore write a run can
 * cause is the context's own access-token persist, as every flow's.
 *
 * ## The order, and why
 *
 *  1. **The queue** (no I/O): the pasted `QueueArn` must be an SQS standard
 *     queue ARN whose queue is the relay's SOURCE queue
 *     (`NOME_FILA_RELAY_AMAZON`). Its DLQ is refused by name: a DLQ destination
 *     would deliver nothing the receiver ever sees.
 *  2. **Configuration** (no I/O): the read switch exactly `on` (D11) and a
 *     complete, usable LWA pair.
 *  3. **The conta** (`loadAmazonContext`): connected, active, a usable stored
 *     credential. A refusal is a result, not a throw.
 *  4. **Amazon's state**: the APPLICATION's destinations, read with a
 *     GRANTLESS token (`getDestinations`; `trocarCredenciaisClienteAmazon`), and
 *     each type's subscription, read with the SELLER's token
 *     (`getSubscription`).
 *  5. **The plan** ({@link planejarAssinaturaNotificacoes}, pure): the
 *     destination on this queue is reused or created; a subscription already
 *     on it is kept; a subscription on ANOTHER destination stops the run with
 *     nothing written (only a person decides to move it); so does one carrying
 *     a `processingDirective`, wherever it delivers: a filter delivers only
 *     part of the order changes, and a subscription cannot be edited, only
 *     deleted and re-created (a person's call); two destinations on this queue
 *     stop it too.
 *  6. **The writes** (`--apply` only): the destination (grantless), then each
 *     missing subscription (seller), each ONCE. A write's error propagates: a
 *     cut or 5xx MAY HAVE LANDED, so the operator re-runs the dry run, which
 *     reads what is there and plans only what is still missing.
 *  7. **The read-back**: the destinations and every subscription are read
 *     again; each must name the destination the run settled on, unfiltered.
 *
 * Idempotent: a second run plans nothing and writes nothing (`ja-configurada`).
 *
 * ## Rule 7
 *
 * No Firestore document is written here. Amazon's side has no precondition:
 * two operators applying at once could each create a destination; the next
 * dry run then reads two on the queue and refuses (`destinos-duplicados`), so a
 * person deletes one. Accepted: this is a one-time, person-run step.
 *
 * ⚠️ Never in a line, a result or the evidence: the queue ARN (it names the AWS
 * account), the seller id, a token. The destination and subscription ids are
 * Amazon-made and opaque; the report prints them.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  type AssinaturaNotificacaoAmazon,
  type CredencialSpApi,
  type DestinoNotificacaoAmazon,
  type TipoNotificacaoAmazon,
  type TokenAcessoLwa,
  arnFilaSqsAmazonValido,
  assinaturaComFiltroAmazon,
  criarAssinaturaAmazon,
  criarDestinoSqsAmazon,
  destinosDaFilaAmazon,
  ehTipoNotificacaoAmazon,
  lerAssinaturaAmazon,
  listarDestinosAmazon,
} from '@delfrance/integrations-amazon-sp-api';
import { NOME_DLQ_RELAY_AMAZON, NOME_FILA_RELAY_AMAZON } from '@delfrance/schemas';

import {
  type ContextoAmazon,
  type ContextoAmazonDeps,
  type CredencialDeps,
  MARGEM_RENOVACAO_ACESSO_MS,
  type OpcoesDeAcesso,
  criarLeitorSpApiAmazon,
  loadAmazonContext,
  trocarCredenciaisClienteAmazon,
} from '../core/contexto';
import {
  ContaAmazonInativaError,
  ContaAmazonNaoConectadaError,
  ContaAmazonNaoEncontradaError,
  ContaAmazonParadaError,
  CredencialAmazonAusenteError,
  CredencialAmazonInvalidaError,
} from '../core/erros';
import { executarEscritaManualAmazon } from '../core/escrita';
import { executarComRenovacaoUnica } from '../core/renovacaoUnica';
import { lerChaveDeChamadasAmazon } from '../core/valvulas';
import { chavesLwaRecusadas, lerAplicacaoLwaAmazon } from '../env';

/** `jsonPayload.fluxo` of this run's call lines, and its log prefix. */
export const FLUXO_ASSINATURA_NOTIFICACOES_AMAZON = 'notificacoes-assinar';

/* -------------------------------------------------------------------------- */
/*                                  The queue                                 */
/* -------------------------------------------------------------------------- */

/** What the pasted ARN names (step 1). */
export type FilaDoArnAmazon = 'origem' | 'dlq' | 'outra' | 'invalida';

/**
 * Which relay queue a pasted ARN names. Pure and total: the grammar first
 * (`arnFilaSqsAmazonValido`), then the queue name — its LAST `:`-segment —
 * compared EXACTLY with the relay contract's two names.
 */
export function filaDoArnAmazon(arn: unknown): FilaDoArnAmazon {
  if (!arnFilaSqsAmazonValido(arn)) return 'invalida';
  const nome = arn.slice(arn.lastIndexOf(':') + 1);
  if (nome === NOME_FILA_RELAY_AMAZON) return 'origem';
  if (nome === NOME_DLQ_RELAY_AMAZON) return 'dlq';
  return 'outra';
}

/* -------------------------------------------------------------------------- */
/*                                  The plan                                  */
/* -------------------------------------------------------------------------- */

export type PlanoDestinoAmazon =
  | { readonly acao: 'existente'; readonly destinationId: string }
  | { readonly acao: 'criar'; readonly nome: string };

export type PlanoAssinaturaTipoAmazon =
  /** Already delivering to this queue's destination: kept. */
  | {
      readonly tipo: TipoNotificacaoAmazon;
      readonly acao: 'existente';
      readonly subscriptionId: string;
    }
  /** None at this payload version: created on `--apply`. */
  | { readonly tipo: TipoNotificacaoAmazon; readonly acao: 'criar' }
  /** Subscribed to ANOTHER destination: the run stops, nothing written. */
  | {
      readonly tipo: TipoNotificacaoAmazon;
      readonly acao: 'outro-destino';
      readonly subscriptionId: string;
      readonly destinationIdAtual: string;
    }
  /**
   * Subscribed WITH a `processingDirective` (a filter), on any destination:
   * only part of the changes would be pushed. The run stops, nothing written.
   */
  | {
      readonly tipo: TipoNotificacaoAmazon;
      readonly acao: 'filtrada';
      readonly subscriptionId: string;
      readonly destinationIdAtual: string;
    };

export interface PlanoAssinaturaNotificacoesAmazon {
  readonly destino: PlanoDestinoAmazon;
  /** The application's destinations on OTHER queues (a count: never their ARNs). */
  readonly outrosDestinos: number;
  readonly assinaturas: readonly PlanoAssinaturaTipoAmazon[];
}

export type DecisaoAssinaturaAmazon =
  | { readonly tipo: 'plano'; readonly plano: PlanoAssinaturaNotificacoesAmazon }
  | { readonly tipo: 'destinos-duplicados'; readonly quantos: number };

/**
 * The plan from what Amazon answered (step 5). Pure and total over its input:
 * `destinosDaFila` are the destinations whose ARN EQUALS the queue's;
 * `assinaturas` holds each requested type's subscription, `null` when there is
 * none at its payload version.
 */
export function planejarAssinaturaNotificacoes(
  destinosDaFila: readonly DestinoNotificacaoAmazon[],
  totalDestinos: number,
  assinaturas: ReadonlyMap<TipoNotificacaoAmazon, AssinaturaNotificacaoAmazon | null>,
): DecisaoAssinaturaAmazon {
  if (destinosDaFila.length > 1) {
    return { tipo: 'destinos-duplicados', quantos: destinosDaFila.length };
  }
  const existente = destinosDaFila[0];
  const destino: PlanoDestinoAmazon =
    existente === undefined
      ? { acao: 'criar', nome: NOME_FILA_RELAY_AMAZON }
      : { acao: 'existente', destinationId: existente.destinationId };
  const planos: PlanoAssinaturaTipoAmazon[] = [];
  for (const [tipo, assinatura] of assinaturas) {
    if (assinatura === null) {
      planos.push({ tipo, acao: 'criar' });
    } else if (assinaturaComFiltroAmazon(assinatura)) {
      planos.push({
        tipo,
        acao: 'filtrada',
        subscriptionId: assinatura.subscriptionId,
        destinationIdAtual: assinatura.destinationId,
      });
    } else if (destino.acao === 'existente' && assinatura.destinationId === destino.destinationId) {
      planos.push({ tipo, acao: 'existente', subscriptionId: assinatura.subscriptionId });
    } else {
      planos.push({
        tipo,
        acao: 'outro-destino',
        subscriptionId: assinatura.subscriptionId,
        destinationIdAtual: assinatura.destinationId,
      });
    }
  }
  return {
    tipo: 'plano',
    plano: {
      destino,
      outrosDestinos: totalDestinos - destinosDaFila.length,
      assinaturas: planos,
    },
  };
}

/** Whether the plan writes anything. */
export function planoEscreve(p: PlanoAssinaturaNotificacoesAmazon): boolean {
  return p.destino.acao === 'criar' || p.assinaturas.some((a) => a.acao === 'criar');
}

/* -------------------------------------------------------------------------- */
/*                               The whole run                                */
/* -------------------------------------------------------------------------- */

export interface EntradaAssinaturaNotificacoesAmazon {
  readonly integracaoId: string;
  /** The relay stack's `QueueArn` output, exactly as pasted. */
  readonly arnFila: string;
  /** 1+ distinct types; `ORDER_CHANGE` always first (the parser's). */
  readonly tipos: readonly TipoNotificacaoAmazon[];
  readonly apply: boolean;
}

/** The context loader's deps: the script hands in its environment, the clock and stdout's logger. */
export type AssinaturaNotificacoesDeps = Omit<ContextoAmazonDeps, 'registro'>;

export type MotivoRecusaAssinaturaAmazon =
  | 'arn-invalido'
  | 'arn-da-dlq'
  | 'fila-desconhecida'
  | 'conta-nao-encontrada'
  | 'conta-inativa'
  | 'conta-nao-conectada'
  | 'credencial-ausente'
  | 'credencial-invalida'
  | 'conta-parada'
  | 'destinos-duplicados'
  | 'assinatura-filtrada'
  | 'assinatura-em-outro-destino';

/** Each requested type, read back after the writes (step 7). */
export interface ConfirmacaoTipoAmazon {
  readonly tipo: TipoNotificacaoAmazon;
  /** The subscription Amazon answers now, or `null` when it answers none. */
  readonly subscriptionId: string | null;
  /** Whether it names the destination the run settled on, with no filter. */
  readonly confirmada: boolean;
}

export interface ConfirmacaoAssinaturaAmazon {
  /** The destination the run settled on (reused or created). */
  readonly destinationId: string;
  /** Whether the re-read finds exactly that destination on the queue. */
  readonly destinoConfirmado: boolean;
  readonly assinaturas: readonly ConfirmacaoTipoAmazon[];
}

export type ResultadoAssinaturaNotificacoesAmazon =
  | {
      readonly tipo: 'configuracao';
      readonly motivo: 'chamadas-desligadas' | 'lwa-ausente' | 'lwa-invalida';
      readonly chaves: readonly string[];
    }
  | {
      readonly tipo: 'recusada';
      readonly motivo: MotivoRecusaAssinaturaAmazon;
      /** The plan, when the refusal came from it (`assinatura-filtrada`, `assinatura-em-outro-destino`). */
      readonly plano: PlanoAssinaturaNotificacoesAmazon | null;
      /** `destinos-duplicados`: how many destinations sit on the queue. */
      readonly quantos: number | null;
    }
  /** Everything already in place: nothing written, `--apply` or not. */
  | { readonly tipo: 'ja-configurada'; readonly plano: PlanoAssinaturaNotificacoesAmazon }
  /** Dry run: read and planned, nothing written. */
  | { readonly tipo: 'simulada'; readonly plano: PlanoAssinaturaNotificacoesAmazon }
  /** `--apply` wrote the plan; the read-back says what Amazon answers now. */
  | {
      readonly tipo: 'aplicada';
      readonly plano: PlanoAssinaturaNotificacoesAmazon;
      readonly confirmacao: ConfirmacaoAssinaturaAmazon;
    };

type ContextoDeEscrita = Pick<ContextoAmazon, 'integracaoId' | 'obterAcesso'>;

/**
 * A GRANTLESS pseudo-context: the app's own access token, minted on first use
 * by ONE `client_credentials` exchange and kept in this closure for this run
 * only (never stored), re-minted when it nears expiry or on the
 * forced-refresh-once rule's demand. The conta id only labels the lines.
 */
function contextoSemConcessao(integracaoId: string, deps: CredencialDeps): ContextoDeEscrita {
  let atual: TokenAcessoLwa | null = null;
  const vencendo = (t: TokenAcessoLwa) =>
    t.obtidoEmMs + t.expiraEmS * 1000 - MARGEM_RENOVACAO_ACESSO_MS <= deps.agora();
  const obterAcesso = async (opts?: OpcoesDeAcesso): Promise<CredencialSpApi> => {
    if (atual === null || opts?.forcarRenovacao === true || vencendo(atual)) {
      atual = await trocarCredenciaisClienteAmazon(integracaoId, deps);
    }
    return { accessToken: atual.accessToken, ref: atual.refCredencial };
  };
  return { integracaoId, obterAcesso };
}

/** A conta refusal of the context loader, as a result motivo; anything else is `null`. */
function motivoDaConta(err: unknown): MotivoRecusaAssinaturaAmazon | null {
  if (err instanceof ContaAmazonNaoEncontradaError) return 'conta-nao-encontrada';
  if (err instanceof ContaAmazonInativaError) return 'conta-inativa';
  if (err instanceof ContaAmazonNaoConectadaError) return 'conta-nao-conectada';
  if (err instanceof CredencialAmazonAusenteError) return 'credencial-ausente';
  if (err instanceof CredencialAmazonInvalidaError) return 'credencial-invalida';
  if (err instanceof ContaAmazonParadaError) return 'conta-parada';
  return null;
}

function recusada(
  motivo: MotivoRecusaAssinaturaAmazon,
  plano: PlanoAssinaturaNotificacoesAmazon | null = null,
  quantos: number | null = null,
): ResultadoAssinaturaNotificacoesAmazon {
  return { tipo: 'recusada', motivo, plano, quantos };
}

/** The whole run (module header). Firestore and Amazon failures other than a conta refusal propagate. */
export async function executarAssinaturaNotificacoesAmazon(
  db: Firestore,
  entrada: EntradaAssinaturaNotificacoesAmazon,
  deps: AssinaturaNotificacoesDeps,
): Promise<ResultadoAssinaturaNotificacoesAmazon> {
  const tipos = entrada.tipos;
  if (
    tipos.length === 0 ||
    !tipos.every(ehTipoNotificacaoAmazon) ||
    new Set(tipos).size !== tipos.length
  ) {
    throw new TypeError('assinaturaNotificacoes.ts: tipos vazios, desconhecidos ou repetidos');
  }

  // 1. The queue — no I/O.
  const fila = filaDoArnAmazon(entrada.arnFila);
  if (fila === 'invalida') return recusada('arn-invalido');
  if (fila === 'dlq') return recusada('arn-da-dlq');
  if (fila === 'outra') return recusada('fila-desconhecida');

  // 2. Configuration — no I/O.
  if (!lerChaveDeChamadasAmazon(deps.ambiente)) {
    return { tipo: 'configuracao', motivo: 'chamadas-desligadas', chaves: ['AMAZON_CHAMADAS'] };
  }
  const lwa = lerAplicacaoLwaAmazon(deps.ambiente);
  if (!lwa.completa) return { tipo: 'configuracao', motivo: 'lwa-ausente', chaves: lwa.faltando };
  const recusadas = chavesLwaRecusadas(lwa.aplicacao);
  if (recusadas.length > 0) {
    return { tipo: 'configuracao', motivo: 'lwa-invalida', chaves: recusadas };
  }

  // 3. The conta.
  const registro = { fluxo: FLUXO_ASSINATURA_NOTIFICACOES_AMAZON };
  const depsDoFluxo: ContextoAmazonDeps = { ...deps, registro };
  let contexto: ContextoAmazon;
  try {
    contexto = await loadAmazonContext(db, entrada.integracaoId, depsDoFluxo);
  } catch (err) {
    const motivo = motivoDaConta(err);
    if (motivo === null) throw err;
    return recusada(motivo);
  }

  // 4. Amazon's state: the app's destinations (grantless), each type's subscription (seller).
  const semConcessao = contextoSemConcessao(entrada.integracaoId, {
    ...depsDoFluxo,
    aplicacao: lwa.aplicacao,
  });
  const leitorSemConcessao = criarLeitorSpApiAmazon(
    entrada.integracaoId,
    () => semConcessao.obterAcesso(),
    depsDoFluxo,
  );
  const lerDestinos = () =>
    executarComRenovacaoUnica(semConcessao, () => listarDestinosAmazon(leitorSemConcessao));
  const lerAssinaturas = async () => {
    const lidas = new Map<TipoNotificacaoAmazon, AssinaturaNotificacaoAmazon | null>();
    for (const tipo of tipos) {
      lidas.set(
        tipo,
        await executarComRenovacaoUnica(contexto, () =>
          lerAssinaturaAmazon(contexto.cliente, tipo),
        ),
      );
    }
    return lidas;
  };

  const destinos = await lerDestinos();
  const decisao = planejarAssinaturaNotificacoes(
    destinosDaFilaAmazon(destinos, entrada.arnFila),
    destinos.length,
    await lerAssinaturas(),
  );

  // 5. The plan.
  if (decisao.tipo === 'destinos-duplicados') {
    return recusada('destinos-duplicados', null, decisao.quantos);
  }
  const { plano } = decisao;
  if (plano.assinaturas.some((a) => a.acao === 'filtrada')) {
    return recusada('assinatura-filtrada', plano);
  }
  if (plano.assinaturas.some((a) => a.acao === 'outro-destino')) {
    return recusada('assinatura-em-outro-destino', plano);
  }
  if (!planoEscreve(plano)) return { tipo: 'ja-configurada', plano };
  if (!entrada.apply) return { tipo: 'simulada', plano };

  // 6. The writes, each ONCE, through the engine's manual entry.
  const engine = { deps: depsDoFluxo, registro };
  let destinationId: string;
  if (plano.destino.acao === 'existente') {
    destinationId = plano.destino.destinationId;
  } else {
    const nome = plano.destino.nome;
    const criado = await executarEscritaManualAmazon({
      ...engine,
      contexto: semConcessao,
      escrever: (cliente) => criarDestinoSqsAmazon(cliente, { nome, arnFila: entrada.arnFila }),
    });
    destinationId = criado.dados.payload.destinationId;
  }
  for (const a of plano.assinaturas) {
    if (a.acao !== 'criar') continue;
    await executarEscritaManualAmazon({
      ...engine,
      contexto,
      escrever: (cliente) => criarAssinaturaAmazon(cliente, { tipo: a.tipo, destinationId }),
    });
  }

  // 7. The read-back.
  const naFila = destinosDaFilaAmazon(await lerDestinos(), entrada.arnFila);
  const relidas = await lerAssinaturas();
  return {
    tipo: 'aplicada',
    plano,
    confirmacao: {
      destinationId,
      destinoConfirmado: naFila.length === 1 && naFila[0]!.destinationId === destinationId,
      assinaturas: tipos.map((tipo) => {
        const lida = relidas.get(tipo) ?? null;
        return {
          tipo,
          subscriptionId: lida?.subscriptionId ?? null,
          confirmada:
            lida !== null &&
            lida.destinationId === destinationId &&
            !assinaturaComFiltroAmazon(lida),
        };
      }),
    },
  };
}

/** Whether the run ended where the operator wanted (the script's exit code). */
export function resultadoAssinaturaOk(r: ResultadoAssinaturaNotificacoesAmazon): boolean {
  if (r.tipo === 'simulada' || r.tipo === 'ja-configurada') return true;
  if (r.tipo !== 'aplicada') return false;
  return r.confirmacao.destinoConfirmado && r.confirmacao.assinaturas.every((a) => a.confirmada);
}

/* -------------------------------------------------------------------------- */
/*                                 The report                                 */
/* -------------------------------------------------------------------------- */

const RECUSA: Readonly<Record<MotivoRecusaAssinaturaAmazon, string>> = {
  'arn-invalido': '--fila não é o ARN de uma fila SQS padrão.',
  'arn-da-dlq':
    '--fila é a DLQ do relay. Use a saída QueueArn da stack (a fila de origem), nunca DlqArn.',
  'fila-desconhecida': `--fila não é a fila de origem do relay (${NOME_FILA_RELAY_AMAZON}). Use a saída QueueArn da stack.`,
  'conta-nao-encontrada': 'a conta não existe ou não é uma conta Amazon.',
  'conta-inativa': 'a conta está inativa.',
  'conta-nao-conectada':
    'a conta não tem seller id: conecte-a antes (scripts/conta-autorizacao-manual.README.md).',
  'credencial-ausente':
    'a conta não tem credencial: conecte-a antes (scripts/conta-autorizacao-manual.README.md).',
  'credencial-invalida': 'a credencial guardada não pode ser lida: conecte a conta de novo.',
  'conta-parada':
    'a Amazon recusou a credencial e a conta está parada: conecte-a de novo antes de assinar.',
  'destinos-duplicados':
    'há mais de um destino da Amazon nesta fila. Apague os excedentes (deleteDestination) e rode de novo.',
  'assinatura-filtrada':
    'a conta já tem assinatura COM filtro (processingDirective): só parte das mudanças de pedido ' +
    'chegaria por push. Uma assinatura não se edita: decida e apague-a (deleteSubscriptionById); ' +
    'a próxima execução a cria sem filtro.',
  'assinatura-em-outro-destino':
    'a conta já tem assinatura apontando para OUTRO destino. Este script não a move: decida e apague-a ' +
    '(deleteSubscriptionById) antes de rodar de novo.',
};

function linhasDoPlano(p: PlanoAssinaturaNotificacoesAmazon): string[] {
  const linhas = [
    p.destino.acao === 'existente'
      ? `destino: já existe nesta fila (destinationId ${p.destino.destinationId})`
      : `destino: nenhum nesta fila → criar "${p.destino.nome}"`,
    `outros destinos do app (outras filas): ${String(p.outrosDestinos)}`,
  ];
  for (const a of p.assinaturas) {
    linhas.push(
      a.acao === 'existente'
        ? `${a.tipo}: já assinada neste destino (subscriptionId ${a.subscriptionId})`
        : a.acao === 'criar'
          ? `${a.tipo}: sem assinatura → criar`
          : a.acao === 'filtrada'
            ? `${a.tipo}: assinada COM filtro (subscriptionId ${a.subscriptionId}, destinationId ${a.destinationIdAtual})`
            : `${a.tipo}: assinada em OUTRO destino (subscriptionId ${a.subscriptionId}, destinationId ${a.destinationIdAtual})`,
    );
  }
  return linhas;
}

/** The report lines (the script prefixes each). Never the ARN, a seller id or a token. */
export function linhasDoResultadoAssinatura(r: ResultadoAssinaturaNotificacoesAmazon): string[] {
  switch (r.tipo) {
    case 'configuracao':
      return [
        r.motivo === 'chamadas-desligadas'
          ? 'RECUSADO: AMAZON_CHAMADAS não é exatamente "on" neste shell. Nada foi lido.'
          : r.motivo === 'lwa-ausente'
            ? `RECUSADO: defina ${r.chaves.join(' e ')} neste shell. Nada foi lido.`
            : `RECUSADO: ${r.chaves.join(' e ')} tem espaço, quebra de linha ou caractere inválido. Nada foi lido.`,
      ];
    case 'recusada':
      return [
        ...(r.plano === null ? [] : linhasDoPlano(r.plano)),
        `RECUSADO: ${RECUSA[r.motivo]}` +
          (r.quantos === null ? '' : ` (${String(r.quantos)} destinos)`) +
          ' Nada foi criado.',
      ];
    case 'ja-configurada':
      return [...linhasDoPlano(r.plano), 'JÁ CONFIGURADA: nada a criar. Nada foi criado.'];
    case 'simulada':
      return [
        ...linhasDoPlano(r.plano),
        'SIMULAÇÃO: nada foi criado. Rode de novo com --apply para criar o que falta.',
      ];
    case 'aplicada': {
      const c = r.confirmacao;
      return [
        ...linhasDoPlano(r.plano),
        `CRIADO. Releitura: destino ${c.destinationId} ${c.destinoConfirmado ? 'confirmado' : 'NÃO confirmado'}`,
        ...c.assinaturas.map(
          (a) =>
            `${a.tipo}: ${a.confirmada ? 'confirmada' : 'NÃO confirmada'}` +
            (a.subscriptionId === null
              ? ' (a Amazon não devolveu assinatura)'
              : ` (subscriptionId ${a.subscriptionId})`),
        ),
        ...(resultadoAssinaturaOk(r)
          ? []
          : ['Algo não confirmou: rode a simulação de novo em alguns minutos e compare.']),
      ];
    }
  }
}

/** The result as evidence: closed codes and Amazon's opaque ids, never the ARN. */
export function evidenciaDaAssinatura(
  r: ResultadoAssinaturaNotificacoesAmazon,
): Record<string, unknown> {
  return { kind: 'resultado', ...r };
}
