/**
 * The shared, PURE half of the four "pedidos a despachar" scripts (Mercado
 * Livre, Shopee, Loja Integrada, Amazon): the command line, the per-conta plan
 * (how many orders were found, how many pedidos an import would create and how
 * many it would update) and the tally of an `--apply` run.
 *
 * Each channel owns the two parts that are channel-specific — WHICH provider
 * states mean "paid and not yet shipped" (its classifier) and the pedido's
 * deterministic document id — and hands this module a list of
 * {@link PedidoDoProvedor}. The writes stay with each channel's existing order
 * importer, the single writer; nothing here writes anything.
 *
 * Pure and total: no clock, no network, no Firestore.
 */

/* -------------------------------------------------------------------------- */
/*                                the command line                            */
/* -------------------------------------------------------------------------- */

/** How far back the provider listing reaches when `--dias` is absent. */
export const DIAS_PADRAO_DESPACHO = 15;

/** The widest `--dias` accepted. */
export const DIAS_MAXIMO_DESPACHO = 60;

export class ArgumentoDespachoInvalidoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgumentoDespachoInvalidoError';
  }
}

export type ArgumentosDespacho =
  | { readonly ajuda: true }
  | {
      readonly ajuda: false;
      /** `--project <id>`, REQUIRED and never inferred. */
      readonly projeto: string;
      /** `--apply`: write through the channel's importer. Absent ⇒ dry run. */
      readonly apply: boolean;
      /** `--conta <id>` (repeatable): only these integrações. `null` ⇒ every active one. */
      readonly contas: readonly string[] | null;
      /** `--dias <n>`: how far back the provider listing reaches. */
      readonly dias: number;
    };

export interface OpcoesArgumentosDespacho {
  /** A report that never writes: `--apply` is refused instead of ignored. */
  readonly somenteLeitura: boolean;
}

const COM_VALOR = new Set(['--project', '--conta', '--dias']);
const SEM_VALOR = new Set(['--apply']);
const AJUDA = new Set(['--help', '-h']);
const DIAS_GRAMATICA = /^[1-9][0-9]{0,2}$/;

/**
 * Parse the script's arguments. An unknown, repeated or misplaced flag refuses
 * the run before any credential is read; `--help` anywhere wins.
 */
export function lerArgumentosDespacho(
  argv: readonly string[],
  opcoes: OpcoesArgumentosDespacho,
): ArgumentosDespacho {
  if (argv.some((a) => AJUDA.has(a))) return { ajuda: true };

  const valores = new Map<string, string[]>();
  const vistos = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    const igual = arg.indexOf('=');
    const flag = arg.startsWith('--') && igual > 0 ? arg.slice(0, igual) : arg;
    if (SEM_VALOR.has(flag)) {
      if (igual > 0) throw new ArgumentoDespachoInvalidoError(`${flag} não recebe valor.`);
      if (flag === '--apply' && opcoes.somenteLeitura) {
        throw new ArgumentoDespachoInvalidoError(
          'Este script é um relatório somente leitura: --apply não existe aqui.',
        );
      }
      vistos.add(flag);
      continue;
    }
    if (!COM_VALOR.has(flag)) {
      throw new ArgumentoDespachoInvalidoError(`Argumento desconhecido: ${arg}`);
    }
    let valor: string | undefined;
    if (igual > 0) valor = arg.slice(igual + 1);
    else {
      valor = argv[i + 1];
      i += 1;
    }
    if (valor === undefined || valor.trim() === '' || valor.startsWith('--')) {
      throw new ArgumentoDespachoInvalidoError(`${flag} exige um valor.`);
    }
    if (flag !== '--conta' && valores.has(flag)) {
      throw new ArgumentoDespachoInvalidoError(`${flag} informado mais de uma vez.`);
    }
    // `--dias` is checked verbatim (` 5` is refused, never trimmed into `5`).
    valores.set(flag, [...(valores.get(flag) ?? []), flag === '--dias' ? valor : valor.trim()]);
    vistos.add(flag);
  }

  const projeto = valores.get('--project')?.[0];
  if (!projeto) {
    throw new ArgumentoDespachoInvalidoError(
      '--project <id> é obrigatório. Este script nunca adivinha o projeto de destino.',
    );
  }

  const diasBruto = valores.get('--dias')?.[0];
  let dias = DIAS_PADRAO_DESPACHO;
  if (diasBruto !== undefined) {
    if (!DIAS_GRAMATICA.test(diasBruto) || Number(diasBruto) > DIAS_MAXIMO_DESPACHO) {
      throw new ArgumentoDespachoInvalidoError(
        `--dias exige um inteiro de 1 a ${String(DIAS_MAXIMO_DESPACHO)}.`,
      );
    }
    dias = Number(diasBruto);
  }

  const contas = valores.get('--conta') ?? null;
  return {
    ajuda: false,
    projeto,
    apply: vistos.has('--apply'),
    contas: contas === null ? null : [...new Set(contas)],
    dias,
  };
}

/* -------------------------------------------------------------------------- */
/*                                  the plan                                  */
/* -------------------------------------------------------------------------- */

/** A channel classifier's verdict on ONE provider order. */
export type DecisaoDespacho =
  | { readonly despachar: true }
  | {
      readonly despachar: false;
      /** Why not — a short slug that is counted, e.g. `envio-shipped`. */
      readonly motivo: string;
    };

/** One provider order, as the channel hands it to {@link planejarDespachoDaConta}. */
export interface PedidoDoProvedor {
  /** The provider's order key (ML order id, Shopee `order_sn`, LI `numero`, Amazon `orderId`). */
  readonly chave: string;
  /** The deterministic `pedidos/{id}` the channel's importer writes this order to. */
  readonly pedidoId: string;
  readonly decisao: DecisaoDespacho;
}

export type AcaoPlanejada = 'criar' | 'atualizar';

/** One order the import would run for. */
export interface AlvoDespacho {
  readonly chave: string;
  readonly pedidoId: string;
  /** From the pedido's existence when the plan was made. */
  readonly acao: AcaoPlanejada;
}

export interface PlanoDespachoConta {
  /** Distinct provider orders listed in the window (any state). */
  readonly encontrados: number;
  /** Of those, the orders the classifier says still need to be dispatched. */
  readonly aDespachar: number;
  /**
   * Distinct ERP pedidos behind {@link aDespachar}. Usually equal to it; smaller
   * when the channel folds several orders into one pedido (an ML cart, `pack_id`).
   */
  readonly pedidos: number;
  /** Pedidos that do not exist yet: the import would CREATE them. */
  readonly criar: number;
  /** Pedidos that already exist: the import would UPDATE them (or find nothing to change). */
  readonly atualizar: number;
  /** The orders left out, counted by the classifier's `motivo`. */
  readonly ignoradosPorMotivo: Readonly<Record<string, number>>;
  /** One per order to dispatch, in input order, each order once. */
  readonly alvos: readonly AlvoDespacho[];
}

/**
 * Fold a conta's provider listing into its plan. An order listed twice (two
 * pages, two windows) counts once — the FIRST occurrence wins. Pedido counts
 * are over distinct pedido ids, so two orders of one cart are one pedido.
 */
export function planejarDespachoDaConta(
  pedidos: readonly PedidoDoProvedor[],
  existentes: ReadonlySet<string>,
): PlanoDespachoConta {
  const vistos = new Set<string>();
  const ignorados: Record<string, number> = {};
  const alvos: AlvoDespacho[] = [];
  const pedidosCriar = new Set<string>();
  const pedidosAtualizar = new Set<string>();

  for (const p of pedidos) {
    if (vistos.has(p.chave)) continue;
    vistos.add(p.chave);
    if (!p.decisao.despachar) {
      ignorados[p.decisao.motivo] = (ignorados[p.decisao.motivo] ?? 0) + 1;
      continue;
    }
    const existe = existentes.has(p.pedidoId);
    alvos.push({ chave: p.chave, pedidoId: p.pedidoId, acao: existe ? 'atualizar' : 'criar' });
    (existe ? pedidosAtualizar : pedidosCriar).add(p.pedidoId);
  }

  return {
    encontrados: vistos.size,
    aDespachar: alvos.length,
    pedidos: pedidosCriar.size + pedidosAtualizar.size,
    criar: pedidosCriar.size,
    atualizar: pedidosAtualizar.size,
    ignoradosPorMotivo: ignorados,
    alvos,
  };
}

/** The distinct pedido ids a plan needs an existence check for. */
export function pedidoIdsParaConferir(pedidos: readonly PedidoDoProvedor[]): string[] {
  return [...new Set(pedidos.filter((p) => p.decisao.despachar).map((p) => p.pedidoId))];
}

/* -------------------------------------------------------------------------- */
/*                               the --apply tally                            */
/* -------------------------------------------------------------------------- */

/**
 * What the channel's importer did with one order, folded to the five outcomes
 * every channel can express. `detalhe` keeps the importer's own outcome name.
 */
export type DesfechoAplicacao = 'criado' | 'atualizado' | 'sem-mudanca' | 'ignorado' | 'falha';

export interface ResultadoAlvo {
  readonly chave: string;
  readonly pedidoId: string | null;
  readonly desfecho: DesfechoAplicacao;
  /** The importer's own outcome, or the error CLASS (never a payload) on `falha`. */
  readonly detalhe: string;
}

export type ContagemAplicacao = Readonly<Record<DesfechoAplicacao, number>>;

export function contarAplicacao(resultados: readonly ResultadoAlvo[]): ContagemAplicacao {
  const contagem: Record<DesfechoAplicacao, number> = {
    criado: 0,
    atualizado: 0,
    'sem-mudanca': 0,
    ignorado: 0,
    falha: 0,
  };
  for (const r of resultados) contagem[r.desfecho] += 1;
  return contagem;
}

/* -------------------------------------------------------------------------- */
/*                                the console line                            */
/* -------------------------------------------------------------------------- */

/** The per-conta summary the scripts print: counts only, never an order. */
export function linhaDoPlano(integracaoId: string, plano: PlanoDespachoConta): string {
  const ignorados = Object.entries(plano.ignoradosPorMotivo)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([motivo, n]) => `${motivo}=${String(n)}`)
    .join(', ');
  return (
    `conta ${integracaoId}: ${String(plano.encontrados)} encontrados · ` +
    `${String(plano.aDespachar)} a despachar (${String(plano.pedidos)} pedidos) · ` +
    `criaria ${String(plano.criar)} · atualizaria ${String(plano.atualizar)}` +
    (ignorados ? ` · fora: ${ignorados}` : '')
  );
}

/** The per-conta `--apply` line. */
export function linhaDaAplicacao(integracaoId: string, contagem: ContagemAplicacao): string {
  return (
    `conta ${integracaoId}: criados ${String(contagem.criado)} · ` +
    `atualizados ${String(contagem.atualizado)} · sem mudança ${String(contagem['sem-mudanca'])} · ` +
    `ignorados ${String(contagem.ignorado)} · falhas ${String(contagem.falha)}`
  );
}
