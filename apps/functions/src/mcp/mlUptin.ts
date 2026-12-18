import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { ESTADO_PUBLICACAO_ML, INTEGRACAO_TIPO, refMatchesIntegracao } from '@delfrance/schemas';
import {
  mlDocumentId,
  mlUptinPreview,
  mlUptinSend,
  isEligibleUptin,
  UPTIN_APPROVAL_TTL_MS,
  UPTIN_CONFIRMATION,
  type MlPreflight,
  type MlUptinPreview,
} from '@delfrance/schemas/mercado-livre';
import {
  integracaoCollection,
  migracaoUptinMercadoLivreCollection as operations,
  produtoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import { digest } from './auth';
import { accountAndPreflight, edit, see } from './mlCommon';
import { McpError, type Tool, type ToolContext } from './types';
import type { Proposal } from './review';

export const prepareUptin = 'preparar_migracao_uptin';
const target = z.strictObject({
  integracaoId: mlDocumentId,
  produtoId: mlDocumentId,
  linkDocId: mlDocumentId,
});
const prepare = target.extend({ motivo: z.string().trim().min(1).max(800) });
type Target = z.infer<typeof target>;

export function uptinRead(
  name: string,
  input: Record<string, unknown>,
): MlPreflight['consulta'] | undefined {
  if (name !== 'avaliar_migracao_uptin' && name !== prepareUptin) return;
  const { produtoId, linkDocId } = (name === prepareUptin ? prepare : target).parse(input);
  return { tipo: 'uptin', produtoId, linkDocId };
}

export function sameUptinTarget(
  item: MlUptinPreview,
  expected: Target,
  itemId: string | null,
  sellerId: number,
) {
  return (
    item.integracaoId === expected.integracaoId &&
    item.produtoId === expected.produtoId &&
    item.linkDocId === expected.linkDocId &&
    item.itemId === itemId &&
    item.sellerId === sellerId
  );
}

async function assess(ctx: ToolContext, input: Target & { motivo?: string }) {
  const { integracaoId, produtoId, linkDocId, motivo } = input;
  const { account, remote } = await accountAndPreflight(ctx, integracaoId);
  const uptin = remote?.uptin;
  const ref = produtoMercadoLivreLinkCollection.docRef(ctx.db, { produtoId }, linkDocId);
  const link = (await ctx.tx.get(ref)).data();
  if (
    !remote ||
    !uptin ||
    !link ||
    !refMatchesIntegracao(link.contaOuterRef, integracaoId) ||
    !sameUptinTarget(uptin, input, link.id ?? null, remote.sellerId)
  )
    throw new McpError('O anúncio ou a conta mudou. Faça uma nova avaliação.');
  const blocked = [...uptin.bloqueios];
  if (
    !blocked.length &&
    (!isEligibleUptin(uptin) ||
      link.isUserProductModel ||
      link.estado === ESTADO_PUBLICACAO_ML.aguardandoMigracao ||
      link.status === 'closed')
  )
    blocked.push('A migração exige um anúncio legado elegível com todas as variações vinculadas.');
  return {
    preview: { uptin, conta: account.nome || integracaoId, ...(motivo ? { motivo } : {}) },
    blocked,
    links: ['/produtos/' + encodeURIComponent(produtoId)],
    ...(motivo && !blocked.length
      ? { confirmations: [UPTIN_CONFIRMATION], send: { uptin, attempt: ctx.id } }
      : {}),
  };
}

export const uptinTools: Record<string, Tool> = {
  avaliar_migracao_uptin: {
    kind: 'read',
    permissions: see,
    schema: target,
    description:
      'Confira a elegibilidade e os vínculos de cada variação de um anúncio legado no Mercado Livre. Apenas consulta.',
    run: (ctx, raw) => assess(ctx, target.parse(raw)),
  },
  [prepareUptin]: {
    kind: 'proposal',
    permissions: edit | PERM.integracao.write,
    schema: prepare,
    description:
      'Proponha a migração de um anúncio legado para UPtin. Somente o operador no ERP pode confirmar o encerramento do original e iniciar a migração.',
    run: (ctx, raw) => assess(ctx, prepare.parse(raw)),
  },
};

type Result = {
  status: Proposal['status'];
  situacao: string;
  destinos: Array<{ id: string; itemId: string }>;
};

/** Read the authoritative journal even after the legacy link has been removed.
 * Neither this read nor a browser-reported result can start or reconcile a migration. */
export async function uptinReceipt(
  { db, tx }: Pick<ToolContext, 'db' | 'tx'>,
  row: Proposal,
  mode: 'consult' | 'record',
): Promise<Result> {
  const conflict: Result = {
    status: 'conflict',
    situacao: 'A conta ou o recibo diverge da revisão aprovada.',
    destinos: [],
  };
  const pending: Result = {
    status: 'unconfirmed',
    situacao: 'Aguardando confirmação da migração. Consulte o recibo sem reenviar.',
    destinos: [],
  };
  const input = prepare.parse(row.input);
  const account = (await tx.get(integracaoCollection.docRef(db, {}, input.integracaoId))).data();
  const item = mlUptinPreview.parse(row.preview.uptin);
  if (
    !account?.ativo ||
    account.tipo !== INTEGRACAO_TIPO.mercadoLivre ||
    !sameUptinTarget(item, input, item.itemId, account.user_id ?? 0)
  )
    return conflict;
  if (!['sending', 'unconfirmed', 'applied'].includes(row.status))
    return {
      status: row.status,
      situacao: String(row.preview.situacao ?? row.blocked.join(' ')),
      destinos: [],
    };
  const send = mlUptinSend.parse(row.send);
  if (row.id !== send.attempt || !isEligibleUptin(item) || !isDeepStrictEqual(item, send.uptin))
    return conflict;
  if (!send.consumed) {
    if (
      mode === 'consult' &&
      row.status === 'sending' &&
      Date.now() <= row.updatedAt + UPTIN_APPROVAL_TTL_MS
    )
      return {
        status: 'sending',
        situacao: 'Aguardando confirmação do operador no ERP.',
        destinos: [],
      };
    // This decision and the ML claim both read and update the same proposal.
    // A late claim must fail if this transaction closes the unconsumed revision first.
    return {
      status: 'conflict',
      situacao: 'Não há reserva para esta proposta. Confira o anúncio e gere outra prévia.',
      destinos: [],
    };
  }
  if (send.erro) return { status: 'validation', situacao: send.erro, destinos: [] };
  const key = digest(item.integracaoId + '|' + item.itemId);
  const snap = await tx.get(operations.docRef(db, {}, key));
  if (!snap.exists) return pending;
  const op = operations.parse(snap.data());
  if (
    op.attempt !== send.attempt ||
    op.sellerUserId !== item.sellerId ||
    op.linkDocId !== item.linkDocId ||
    op.produtoId !== item.produtoId
  )
    return conflict;
  if (!op.completed)
    return op.providerConfirmed
      ? {
          ...pending,
          situacao: 'O Mercado Livre recebeu a solicitação. Aguardando os novos anúncios.',
        }
      : pending;
  const destinos = op.destinos ?? [];
  if (
    destinos.length !== item.variacoes.length ||
    new Set(destinos.map((d) => d.itemId)).size !== destinos.length ||
    !item.variacoes.every((v) =>
      destinos.some((d) => d.id === v.id && /^MLB\d+$/.test(d.itemId) && d.itemId !== item.itemId),
    )
  )
    return conflict;
  return {
    status: 'applied',
    situacao: 'Migração concluída e vínculos conferidos no ERP.',
    destinos,
  };
}
