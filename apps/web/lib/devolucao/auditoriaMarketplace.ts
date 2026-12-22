'use client';

/**
 * "Auditar devolução no marketplace" — the browser half.
 *
 * The web never computes a verdict (root `CLAUDE.md` rule 5): the channel
 * backend that holds the conta's credentials (`apps/mercado-livre`,
 * `apps/shopee`) reads the marketplace, folds the answer into the audit
 * incidente on the ORIGIN pedido and answers the stored block. This module only
 * picks the backend by canal, sends the three ids of the shared contract
 * (`pedidoAuditoriaDevolucaoSchema`) and hands back the block, already parsed by
 * the clients with `respostaAuditoriaDevolucaoSchema` (tolerant verdicts, so a
 * newer backend never turns an answer into a failure).
 *
 * Every call is best-effort for the caller: the creation transaction already
 * wrote the `pendente` stub, due right away, so a failed call only delays the
 * answer until the daily sweep.
 */
import { useMemo } from 'react';
import { FirebaseError } from 'firebase/app';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  type AuditoriaDevolucao,
  type CanalAuditoriaDevolucao,
  type PedidoAuditoriaDevolucao,
} from '@delfrance/schemas';
import {
  MercadoLivreClientHttpError,
  MercadoLivreClientNetworkError,
  useMercadoLivreClient,
  type MercadoLivreClient,
} from '@/lib/mercado-livre/client';
import {
  ShopeeClientHttpError,
  ShopeeClientNetworkError,
  useShopeeClient,
  type ShopeeClient,
} from '@/lib/shopee/client';

/** One audit, addressed: the canal picks the backend, the rest is the route body. */
export interface AlvoAuditoriaDevolucao extends PedidoAuditoriaDevolucao {
  canal: CanalAuditoriaDevolucao;
}

/** The two channel clients; `null` while signed out. */
export interface ClientesAuditoria {
  mercadoLivre: Pick<MercadoLivreClient, 'auditoriaDevolucao' | 'cienteAuditoriaDevolucao'> | null;
  shopee: Pick<ShopeeClient, 'auditoriaDevolucao' | 'cienteAuditoriaDevolucao'> | null;
}

/** No client for the canal — the session is gone (signed out mid-flow). */
export class AuditoriaSemSessaoError extends Error {
  constructor() {
    super('Sessão encerrada. Entre novamente para consultar a auditoria.');
    this.name = 'AuditoriaSemSessaoError';
  }
}

function clienteDo(clientes: ClientesAuditoria, canal: CanalAuditoriaDevolucao) {
  const cliente =
    canal === CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre ? clientes.mercadoLivre : clientes.shopee;
  if (cliente === null) throw new AuditoriaSemSessaoError();
  return cliente;
}

/** The route body: exactly the three ids, never the canal (the strict schema refuses extras). */
function corpo(alvo: AlvoAuditoriaDevolucao): PedidoAuditoriaDevolucao {
  return {
    integracaoId: alvo.integracaoId,
    pedidoOrigemId: alvo.pedidoOrigemId,
    entradaId: alvo.entradaId,
  };
}

/** Run one check now on the channel backend and answer the block as stored after it. */
export async function conferirAuditoriaDevolucao(
  clientes: ClientesAuditoria,
  alvo: AlvoAuditoriaDevolucao,
): Promise<AuditoriaDevolucao> {
  const { auditoria } = await clienteDo(clientes, alvo.canal).auditoriaDevolucao(corpo(alvo));
  return auditoria;
}

/** Record that the operator saw the result (`cienteEm`); the backend resolves the aviso. */
export async function registrarCienteAuditoriaDevolucao(
  clientes: ClientesAuditoria,
  alvo: AlvoAuditoriaDevolucao,
): Promise<AuditoriaDevolucao> {
  const { auditoria } = await clienteDo(clientes, alvo.canal).cienteAuditoriaDevolucao(corpo(alvo));
  return auditoria;
}

/**
 * The message for a failure this flow EXPECTS — the channel backend refused or
 * could not be reached, its answer did not parse, the ID token could not be
 * minted, or the session is gone — or `null` for anything else, which the caller
 * must rethrow (root `CLAUDE.md` rule 6: no generic catch).
 */
export function mensagemDeFalhaDaAuditoria(err: unknown): string | null {
  if (
    err instanceof MercadoLivreClientHttpError ||
    err instanceof MercadoLivreClientNetworkError ||
    err instanceof ShopeeClientHttpError ||
    err instanceof ShopeeClientNetworkError ||
    err instanceof AuditoriaSemSessaoError
  ) {
    // A refusal (422) carries the bare reason code as its message.
    return ROTULO_MOTIVO.get(err.message) ?? err.message;
  }
  if (err instanceof FirebaseError) return 'Não foi possível validar a sessão. Tente novamente.';
  return null;
}

/**
 * Operator copy for a {@link MOTIVO_AUDITORIA_INDISPONIVEL} code. A code this
 * build does not know (a newer backend) comes back raw, never blank.
 */
const ROTULO_MOTIVO: ReadonlyMap<string, string> = new Map([
  [
    MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento,
    'O aplicativo do Mercado Livre não tem a permissão “Faturamento”, então as tarifas não puderam ser lidas.',
  ],
  [
    MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas,
    'O aplicativo da Shopee não tem acesso às métricas da loja, então a reputação não pôde ser lida.',
  ],
  [
    MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada,
    'A conta do marketplace está desconectada. Reconecte-a em Canais e reconfira.',
  ],
  [
    MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado,
    'O pedido de origem não foi importado por esta conta do marketplace.',
  ],
  [
    MOTIVO_AUDITORIA_INDISPONIVEL.auditoriaNaoAplicavel,
    'A devolução não está mais vinculada a este pedido, ou a operação não audita devoluções.',
  ],
  [
    MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    'O marketplace respondeu com erro. O sistema vai tentar de novo.',
  ],
]);

export function rotuloMotivoAuditoria(codigo: string): string {
  return ROTULO_MOTIVO.get(codigo) ?? `Motivo informado pelo sistema: ${codigo}`;
}

/** The two operations bound to the signed-in user's clients. */
export interface AuditoriaMarketplace {
  conferir(alvo: AlvoAuditoriaDevolucao): Promise<AuditoriaDevolucao>;
  ciente(alvo: AlvoAuditoriaDevolucao): Promise<AuditoriaDevolucao>;
}

export function useAuditoriaMarketplace(): AuditoriaMarketplace {
  const mercadoLivre = useMercadoLivreClient();
  const shopee = useShopeeClient();
  return useMemo(() => {
    const clientes: ClientesAuditoria = { mercadoLivre, shopee };
    return {
      conferir: (alvo) => conferirAuditoriaDevolucao(clientes, alvo),
      ciente: (alvo) => registrarCienteAuditoriaDevolucao(clientes, alvo),
    };
  }, [mercadoLivre, shopee]);
}
