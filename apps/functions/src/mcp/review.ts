import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { PERM } from '@delfrance/auth';
import {
  grupoDeVariacoesCollection,
  mcpRecords,
  mlChartOperationCollection,
} from '@delfrance/data/admin/collections';
import { docIdSchema, type MlSizeChart } from '@delfrance/schemas';
import { findChartRow, mlUptinPreview } from '@delfrance/schemas/mercado-livre';
import { authorize, denied, digest, expiry, requireBits, type Principal } from './auth';
import { marketplaceRemote, marketplaceTools } from './marketplace';
import { see } from './mlCommon';
import { localChartLink } from './mlCharts';
import { prepareUptin, uptinReceipt } from './mlUptin';
import { catalogTools } from './catalog';
import { editOwner, estadoDoProduto, promoteEdit, proporEdicaoProduto } from './catalogEdit';
import { newProductUploads, promoteNewProduct } from './catalogMedia';
import { contextTools } from './context';
import { docsTools } from './docs';
import { mediaTools, promoteMedia, stageMedia } from './media';
import {
  catalogPhoto,
  originalPhoto,
  photoTools,
  photoMeta,
  stage,
  promote,
  photoBits,
  thumbnail,
} from './photos';
import {
  combinar,
  edicaoDe,
  juncaoSchema,
  mergeInput,
  produtoDaJuncao,
  registro,
  type Conflito,
} from './merge';
import { groupIds, missingFromProduct } from './missing';
import { McpError, type Tool, type ToolResult } from './types';
import { prepareUploads, uploadTools } from './uploads';

const id = z.uuid(),
  revision = z.number().int().positive(),
  bag = z.record(z.string(), z.unknown()),
  comment = z.string().max(2000).optional();
/** The agent's own undecided proposal that a new one takes the place of. */
export const replacement = z.strictObject({
  id: id.describe('ID da proposta antiga, de listar_propostas ou consultar_proposta.'),
  revision: revision.describe('Revisão atual da proposta antiga. Se mudou, consulte de novo.'),
  motivo: z
    .string()
    .trim()
    .min(1)
    .max(400)
    .optional()
    .describe('O que mudou em relação à antiga, em uma frase, para o operador.'),
});
export const consoleReview = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('get'), id }),
  z.strictObject({ action: z.literal('edit'), id, revision, input: bag }),
  z.strictObject({
    action: z.literal('review'),
    id,
    revision,
    decision: z.enum(['approve', 'reject', 'changes']),
    comment,
    confirmations: z.array(z.string().max(500)).max(100),
  }),
  z.strictObject({
    action: z.literal('sent'),
    id,
    revision,
    status: z.enum(['applied', 'validation', 'unconfirmed']),
    comment,
  }),
]);
const schema = z.object({
  id,
  revision,
  tool: z.string(),
  input: bag,
  preview: bag,
  comment,
  createdAt: z.number(),
  updatedAt: z.number(),
  status: z.enum([
    'draft',
    'review',
    'changes',
    'applied',
    'rejected',
    'conflict',
    'sending',
    'validation',
    'unconfirmed',
    'withdrawn',
  ]),
  warnings: z.array(z.string()),
  blocked: z.array(z.string()),
  confirmations: z.array(z.string()),
  links: z.array(z.string()),
  send: bag.optional(),
  juncao: juncaoSchema.optional(),
});
export type Proposal = z.infer<typeof schema>;
/** Statuses nothing has acted on yet: the operator may still approve, and the agent may withdraw. */
const OPEN: readonly string[] = ['draft', 'review', 'changes', 'conflict'];
const STATUS_HINT =
  'Status: draft (bloqueada), review (aguarda o operador), changes (ajustes pedidos, leia comment), conflict (dados mudaram), applied (aplicada), rejected (rejeitada), withdrawn (retirada), sending, validation ou unconfirmed (envio a um canal em andamento).';
const EDICAO = 'propor_edicao_produto';
export const JUNTAR = 'juntar_propostas';
const queryTools: Record<string, Tool> = {
  consultar_migracao_uptin: {
    kind: 'read',
    description:
      'Consulte o recibo pelo id da proposta UPtin. Mostra bloqueios e os novos anúncios por variação sem reenviar nem alterar vínculos.',
    schema: z.strictObject({ id }),
    permissions: see,
    async run(ctx, input) {
      const key = id.parse(input.id);
      const data = (await ctx.tx.get(ref(ctx.db, key))).data();
      if (!data || data.uid !== ctx.uid) throw denied();
      const row = schema.parse(JSON.parse(z.string().parse(data.json)));
      if (row.tool !== prepareUptin || row.id !== key) throw denied();
      const result = await uptinReceipt(ctx, row, 'consult');
      return {
        preview: {
          id: key,
          itemId: mlUptinPreview.parse(row.preview.uptin).itemId,
          ...result,
          bloqueios: row.blocked,
          comentario: row.comment ?? null,
        },
      };
    },
  },
  consultar_proposta: {
    kind: 'read',
    description:
      'Consulte uma proposta pelo id: status, revisão, comentário do operador e a entrada enviada (input), para montar uma proposta corrigida. Em propor_produto, produtoId é o ID que o produto terá depois de aprovado. ' +
      STATUS_HINT,
    schema: z.strictObject({ id }),
    permissions: PERM.produto.read,
    async run() {
      throw denied();
    },
  },
  listar_propostas: {
    kind: 'read',
    description:
      'Liste as 50 propostas mais recentes, com produto, nome e SKU. Use antes de propor para não duplicar uma proposta pendente. ' +
      STATUS_HINT,
    schema: z.strictObject({}),
    permissions: PERM.produto.read,
    async run() {
      throw denied();
    },
  },
  [JUNTAR]: {
    kind: 'proposal',
    description:
      'Junte de 2 a 10 propostas suas, ainda não decididas, do MESMO produto existente em uma única proposta (propor_edicao_produto), para o operador aprovar uma vez só. O servidor lê as entradas guardadas: não envie os dados de novo. Campos diferentes são unidos sozinhos. Se duas propostas divergem em um campo, ou se o cadastro mudou, a resposta traz criada: false e conflitos, e nada muda: decida cada um e repita a chamada com o valor escolhido em ajustes ou com o campo em descartar. Suas decisões aparecem para o operador. As originais são retiradas na mesma operação. Não junta produto novo, criação ou alteração de tabela de medidas, anúncios, envios ao Mercado Livre nem preços de vários produtos.',
    schema: mergeInput,
    permissions: PERM.produto.read | PERM.produto.write,
    async run() {
      throw denied();
    },
  },
  retirar_proposta: {
    kind: 'withdraw',
    description:
      'Retire uma proposta sua que ainda não foi decidida (draft, review, changes ou conflict), por exemplo depois de criar a proposta corrigida. Informe a revisão atual (consultar_proposta). Não desfaz uma proposta aprovada, aplicada ou em envio, nem um conflict surgido depois da aprovação.',
    schema: z.strictObject({ id, revision, motivo: z.string().trim().min(1).max(500) }),
    permissions: PERM.produto.read,
    async run() {
      throw denied();
    },
  },
};
export const tools: Record<string, Tool> = {
  ...docsTools,
  ...catalogTools,
  [EDICAO]: proporEdicaoProduto,
  ...marketplaceTools,
  ...photoTools,
  ...mediaTools,
  ...uploadTools,
  ...contextTools,
  ...queryTools,
};
type Promoter = {
  run: (
    db: Firestore,
    actor: Principal,
    input: Record<string, unknown>,
    key: string,
  ) => Promise<void>;
  /** The record the bytes land on, which keys the promotion lock; null when nothing is staged. */
  owner: (input: Record<string, unknown>, key: string) => [unknown, unknown] | null;
};
const ownInput = (input: Record<string, unknown>): [unknown, unknown] => [
  input.owner ?? 'product',
  input.id,
];
// Proposals whose approval first copies private staged bytes to the catalog. A new
// product's media lands under the product it creates, whose id is the proposal id.
const promoters: Record<string, Promoter> = {
  organizar_fotos: { run: (db, actor, input) => promote(db, actor, input), owner: ownInput },
  organizar_midia: { run: (db, actor, input) => promoteMedia(db, actor, input), owner: ownInput },
  [EDICAO]: { run: promoteEdit, owner: editOwner },
  propor_produto: {
    run: promoteNewProduct,
    owner: (input, key) =>
      Object.values(newProductUploads(input)).some((ids) => ids.length) ? ['product', key] : null,
  },
};
export function checkTool(name: string) {
  if (!Object.hasOwn(tools, name)) throw new McpError('Ferramenta desconhecida.');
  return tools[name]!;
}
export function canRun(actor: Principal, tool: Tool) {
  const needed =
    tool.kind === 'context'
      ? 'context.write'
      : tool.kind === 'upload' || tool === photoTools.obter_foto
        ? 'photos.stage'
        : tool.kind === 'proposal' || tool.kind === 'withdraw'
          ? 'catalog.propose'
          : 'catalog.read';
  return (
    (!actor.grant || actor.grant.scopes.includes(needed)) &&
    (actor.mask & tool.permissions) === tool.permissions
  );
}
/** The bits one call needs: an account, or a part of a complete edit, may ask for more. */
function needed(tool: Tool, input: Record<string, unknown>) {
  return (
    tool.permissions |
    (input.integracaoId ? (tool.accountPermissions ?? 0n) : 0n) |
    (tool.inputPermissions?.(input) ?? 0n)
  );
}
function requireAccount(bits: bigint, tool: Tool, input: Record<string, unknown>) {
  const required = needed(tool, input);
  if ((bits & required) !== required)
    throw new McpError(
      input.integracaoId
        ? 'É necessário acesso de leitura a integrações para usar integracaoId. Omita-o para usar só os dados do ERP.'
        : 'É necessário acesso de leitura a integrações (preços e contas) e de escrita a arquivos (fotos, vídeos e anexos) para estas partes da edição.',
    );
}
export function boundedJson(value: unknown, limit = 400_000): string {
  const raw = JSON.stringify(value, (key, v: unknown) => {
    if (
      ['__proto__', 'prototype', 'constructor'].includes(key) ||
      typeof v === 'bigint' ||
      (typeof v === 'number' && !Number.isFinite(v))
    )
      throw new McpError('Valor inválido.');
    return v;
  });
  if (!raw || Buffer.byteLength(raw) > limit)
    throw new McpError('Divida esta operação em seleções menores.');
  return raw;
}
const ref = (db: Firestore, key: string) => mcpRecords.proposals.docRef(db, {}, key);
function unpack(
  data: FirebaseFirestore.DocumentData | undefined,
  actor: Principal,
  bits: bigint,
  lease?: string,
) {
  if (!data || data.uid !== actor.uid) throw denied();
  if (lease && (data.photoLease !== lease || data.leaseUntil <= Date.now())) throw denied();
  if (!lease && data.leaseUntil > Date.now())
    throw new McpError('Fotos em processamento. Aguarde até três minutos e recarregue a proposta.');
  const row = schema.parse(JSON.parse(z.string().parse(data.json)));
  requireBits(bits, needed(checkTool(row.tool), row.input));
  return row;
}
function persist(
  db: Firestore,
  tx: Transaction,
  actor: Principal,
  row: Proposal,
  mark: { replacedBy?: string } = {},
) {
  const data = { uid: actor.uid, updatedAt: row.updatedAt, json: boundedJson(row), ...mark };
  tx.set(ref(db, row.id), data);
  tx.create(mcpRecords.audit.docRef(db, {}, row.id + '-' + String(row.revision)), {
    ...data,
    source: actor.grant ? 'mcp' : 'erp',
    sessionId: actor.grant?.id ?? null,
    status: row.status,
    revision: row.revision,
    proposalId: row.id,
  });
  return row;
}
function pending(row: Proposal, rev: number, edit = false) {
  if (
    (row.tool === prepareUptin && row.send?.consumed === true) ||
    row.revision !== rev ||
    !['review', 'changes', 'draft', ...(edit ? ['conflict'] : [])].includes(row.status)
  )
    throw new McpError('Esta revisão não está mais disponível. Recarregue.');
}
function details(result: ToolResult) {
  return {
    preview: result.preview,
    confirmations: result.confirmations ?? [],
    warnings: result.warnings ?? [],
    blocked: result.blocked ?? [],
    links: result.links ?? [],
    send: result.send,
  };
}
export function assertApproval(row: Proposal, checks: string[]) {
  if (
    row.status !== 'review' ||
    row.blocked.length ||
    row.confirmations.some((c) => !checks.includes(c))
  )
    throw new McpError('Resolva os bloqueios e confirme todos os impactos.');
}
export function unchanged(row: Proposal, result: ToolResult) {
  return (
    !result.blocked?.length &&
    isDeepStrictEqual(
      JSON.parse(boundedJson(details(row))),
      JSON.parse(boundedJson(details(result))),
    )
  );
}
async function remote(
  db: Firestore,
  actor: Principal,
  name: string,
  input: Record<string, unknown>,
) {
  const tool = checkTool(name);
  if (!tool.prepare && !Object.hasOwn(marketplaceTools, name)) return;
  // Before any read of the account's listings or of orders, and before Mercado Livre is asked
  // anything.
  const bits = await db.runTransaction((tx) => authorize(db, tx, actor, tool.permissions));
  requireAccount(bits, tool, input);
  if (tool.prepare) return tool.prepare({ db, actor, bits }, input);
  if (await localChartLink(db, name, input)) return;
  return marketplaceRemote(name, input, actor.uid);
}
async function evidence(
  db: Firestore,
  tx: Transaction,
  actor: Principal,
  bits: bigint,
  input: Record<string, unknown>,
) {
  if (typeof input.uploadId === 'string') {
    requireBits(bits, photoBits);
    await photoMeta(db, tx, actor.uid, input.uploadId);
  }
}
async function propose(
  db: Firestore,
  actor: Principal,
  name: string,
  input: Record<string, unknown>,
  key: string,
  edit?: number,
  replaces?: z.infer<typeof replacement>,
) {
  const tool = checkTool(name);
  tool.schema.parse(input);
  if (name === 'preparar_envios') return prepareUploads(db, actor, input);
  if (tool.kind === 'upload')
    return name === 'enviar_arquivo' ? stageMedia(db, actor, input) : stage(db, actor, input);
  boundedJson(input);
  if (name === 'obter_foto') return thumbnail(db, actor, id.parse(input.uploadId));
  if (name === 'ver_foto_produto') return catalogPhoto(db, actor, input);
  if (name === 'baixar_foto_original') return originalPhoto(db, actor, input);
  const external = await remote(db, actor, name, input);
  const now = Date.now();
  return db.runTransaction(async (tx) => {
    const bits = await authorize(db, tx, actor, tool.permissions);
    requireAccount(bits, tool, input);
    let prior: Proposal | undefined;
    if (tool.kind === 'proposal') {
      const snap = await tx.get(ref(db, key));
      if (snap.exists) {
        prior = unpack(snap.data(), actor, bits);
        if (edit === undefined) {
          if (prior.tool !== name || !isDeepStrictEqual(input, prior.input))
            throw new McpError('A chave de repetição já foi usada em outra proposta.');
          // A repeated call replaces nothing twice, but must not claim a replacement
          // the first call never made.
          if (replaces && (await tx.get(ref(db, replaces.id))).get('replacedBy') !== key)
            throw new McpError(
              'Esta proposta já existe e não substituiu a proposta citada. Retire a antiga com retirar_proposta.',
            );
          return prior;
        }
        pending(prior, edit, true);
        if (prior.tool !== name) throw denied();
      } else if (edit !== undefined) throw denied();
    }
    const replaced = replaces
      ? await withdrawable(db, tx, actor, bits, replaces.id, replaces.revision).catch(
          (err: unknown) => {
            if (err instanceof McpError)
              throw new McpError('A nova proposta não foi criada. ' + err.message);
            throw err;
          },
        )
      : null;
    await evidence(db, tx, actor, bits, input);
    const createdAt = prior?.createdAt ?? now;
    const result = await tool.run(
      { db, tx, uid: actor.uid, bits, id: key, now: createdAt, applying: false, remote: external },
      input,
    );
    if (tool.kind !== 'proposal') {
      if (tool.kind === 'context') result.apply?.();
      return details(result);
    }
    const row: Proposal = {
      id: key,
      revision: (prior?.revision ?? 0) + 1,
      createdAt,
      updatedAt: now,
      tool: name,
      input,
      status: result.blocked?.length ? 'draft' : 'review',
      ...details(result),
      // The operator's edit keeps the record of the proposals this one was merged from.
      ...(prior?.juncao ? { juncao: prior.juncao } : {}),
    };
    // One transaction: the operator never sees both, nor neither.
    if (replaced) {
      const motivo = replaces?.motivo ? ': ' + replaces.motivo : '';
      persist(
        db,
        tx,
        actor,
        withdrawn(replaced, 'Substituída pelo agente pela proposta ' + key + motivo),
        { replacedBy: key },
      );
    }
    return persist(db, tx, actor, row);
  });
}
/**
 * Reads the agent's own proposal and requires it to be undecided. Rule 7 tier 1: status and
 * revision are re-derived from the transaction read, so a withdrawal (or a replacement) racing
 * an approval, a console edit or a photo promotion loses with an error instead of overwriting
 * the winner. Reads only: the caller writes `withdrawn(row)` after its own reads.
 */
async function withdrawable(
  db: Firestore,
  tx: Transaction,
  actor: Principal,
  bits: bigint,
  key: string,
  rev: number,
) {
  const row = unpack((await tx.get(ref(db, key))).data(), actor, bits);
  if (!OPEN.includes(row.status))
    throw new McpError(
      'Uma proposta com status ' + row.status + ' não pode ser retirada. ' + STATUS_HINT,
    );
  if (row.revision !== rev)
    throw new McpError(
      'A proposta está na revisão ' +
        String(row.revision) +
        '. Consulte-a com consultar_proposta antes de retirar.',
    );
  pending(row, rev, true);
  // `conflict` is undecided only when approval found changed data (no approval audit).
  // A size-chart proposal also reaches `conflict` from the send receipt, after the
  // operator approved it and part of it may be live on the channel: that one stays
  // with the operator. Every approval writes `<id>-approved-<revision>`, so any such
  // audit at an earlier revision means the proposal was approved at least once.
  if (row.revision > 1) {
    const approvals = await tx.getAll(
      ...Array.from({ length: row.revision - 1 }, (_, i) =>
        mcpRecords.audit.docRef(db, {}, key + '-approved-' + String(i + 1)),
      ),
    );
    if (approvals.some((s) => s.exists))
      throw new McpError(
        'Esta proposta já foi aprovada e pode ter sido enviada a um canal. Só o operador pode resolvê-la em /produtos/revisoes.',
      );
  }
  return row;
}
const withdrawn = (row: Proposal, comment: string): Proposal => ({
  ...row,
  status: 'withdrawn',
  revision: row.revision + 1,
  updatedAt: Date.now(),
  comment,
});
/**
 * Merges the agent's own undecided proposals for one product into one complete edit. The
 * proposals are read twice: once to find the conflicts and the chart Mercado Livre must be
 * asked about, and again in the transaction that writes. The second read decides everything
 * anew (`withdrawable`, then `combinar` against the live product), so an approval, an edit or
 * a product change in between leaves the originals as they are. The new proposal and the
 * withdrawals are one write: at most 11 documents and their audits of 400 kB each, below
 * Firestore's limit for a transaction.
 */
async function juntar(
  db: Firestore,
  actor: Principal,
  args: Record<string, unknown>,
  key: string,
): Promise<{ row: Proposal } | { conflitos: Conflito[] }> {
  const { propostas, motivo, ...escolhas } = mergeInput.parse(args);
  const pedido = bag.parse(JSON.parse(boundedJson({ propostas, motivo, ...escolhas })));
  if (new Set(propostas.map((p) => p.id)).size !== propostas.length)
    throw new McpError('Proposta repetida em propostas.');
  if (propostas.some((p) => p.id === key))
    throw new McpError('Use um requestId novo para juntar propostas.');
  const { permissions } = checkTool(JUNTAR);
  const tool = checkTool(EDICAO);
  const contexto = (tx: Transaction, bits: bigint, now: number) => ({
    db,
    tx,
    uid: actor.uid,
    bits,
    id: key,
    now,
    applying: false,
  });
  async function ler(tx: Transaction) {
    const bits = await authorize(db, tx, actor, permissions);
    const snap = await tx.get(ref(db, key));
    if (snap.exists) {
      const prior = unpack(snap.data(), actor, bits);
      if (!isDeepStrictEqual(prior.juncao?.pedido, pedido))
        throw new McpError('A chave de repetição já foi usada em outra proposta.');
      return { prior };
    }
    const originais: Proposal[] = [];
    for (const { id: original, revision: rev } of propostas)
      originais.push(
        await withdrawable(db, tx, actor, bits, original, rev).catch((err: unknown) => {
          if (err instanceof McpError)
            throw new McpError('Nada foi criado. Proposta ' + original + ': ' + err.message);
          throw err;
        }),
      );
    const vivo = await estadoDoProduto(contexto(tx, bits, 0), produtoDaJuncao(originais));
    return { bits, originais, ...combinar(originais, vivo, escolhas) };
  }
  const antes = await db.runTransaction(ler);
  if (antes.prior) return { row: antes.prior };
  if (antes.conflitos.length) return { conflitos: antes.conflitos };
  const external = await remote(db, actor, EDICAO, antes.input);
  return db.runTransaction(async (tx) => {
    const lido = await ler(tx);
    if (lido.prior) return { row: lido.prior };
    const { bits, originais, input, conflitos, decisoes } = lido;
    if (conflitos.length) return { conflitos };
    requireAccount(bits, tool, input);
    const now = Date.now();
    const result = await tool.run({ ...contexto(tx, bits, now), remote: external }, input);
    const row: Proposal = {
      id: key,
      revision: 1,
      createdAt: now,
      updatedAt: now,
      tool: EDICAO,
      input,
      status: result.blocked?.length ? 'draft' : 'review',
      ...details(result),
      juncao: registro(originais, decisoes, pedido, motivo),
    };
    for (const original of originais)
      persist(db, tx, actor, withdrawn(original, 'Juntada pelo agente na proposta ' + key), {
        replacedBy: key,
      });
    return { row: persist(db, tx, actor, row) };
  });
}
/** The agent withdraws its own undecided proposal. */
export async function withdraw(
  db: Firestore,
  actor: Principal,
  key: string,
  rev: number,
  motivo: string,
) {
  return db.runTransaction(async (tx) => {
    const bits = await authorize(db, tx, actor);
    const row = await withdrawable(db, tx, actor, bits, key, rev);
    return persist(db, tx, actor, withdrawn(row, 'Retirada pelo agente: ' + motivo));
  });
}
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
/** The parent SKU a product proposal resolved, which is what an approval would create. */
const proposedSku = (row: Pick<Proposal, 'preview' | 'input'>) => {
  const sku = record(row.preview.depois).sku ?? row.input.sku;
  return typeof sku === 'string' ? sku : null;
};
/**
 * The agent's other undecided proposals for the same new SKU, or for the same existing
 * product. Agent-facing advice only: it is never stored in the proposal's warnings, because
 * approval compares those with unchanged() and withdrawing the twin would then turn this
 * proposal into a false conflict.
 */
async function pendentes(db: Firestore, actor: Principal, row: Proposal) {
  const novo = row.tool === 'propor_produto';
  const alvo = (p: Proposal) => (novo ? proposedSku(p) : (edicaoDe(p)?.produtoId ?? null));
  const meu = alvo(row);
  if (!meu || !OPEN.includes(row.status)) return {};
  const snap = await mcpRecords.proposals
    .ref(db, {})
    .where('uid', '==', actor.uid)
    .orderBy('updatedAt', 'desc')
    .limit(50)
    .get();
  const outras = snap.docs.flatMap((d) => {
    const other = schema.parse(JSON.parse(z.string().parse(d.get('json'))));
    return other.id !== row.id &&
      (other.tool === 'propor_produto') === novo &&
      OPEN.includes(other.status) &&
      alvo(other) === meu
      ? [{ id: other.id, revision: other.revision, status: other.status, tool: other.tool }]
      : [];
  });
  if (!outras.length) return {};
  return novo
    ? {
        propostasPendentesMesmoSku: outras.map(({ tool: _tool, ...p }) => p),
        aviso:
          'Outras propostas pendentes usam o mesmo SKU. Se esta proposta as substitui, retire as antigas com retirar_proposta. Da próxima vez, cite a antiga em substitui.',
      }
    : {
        propostasPendentesMesmoProduto: outras,
        aviso:
          'Há outras propostas pendentes deste produto. Aprovar uma costuma invalidar as outras, e o operador teria de revisar cada uma. Se fazem parte do mesmo pedido, junte todas agora com ' +
          JUNTAR +
          ', citando esta (id e revision) e as listadas.',
      };
}
/** Advice for the agent on a new product still under review; never stored, like `sameSku`. */
async function missing(db: Firestore, row: Proposal) {
  if (row.tool !== 'propor_produto' || !OPEN.includes(row.status)) return [];
  const refs = groupIds(row.preview).map((g) => grupoDeVariacoesCollection.docRef(db, {}, g));
  const groups = refs.length ? await db.getAll(...refs) : [];
  return missingFromProduct(
    row.preview,
    groups.map((g) => g.get('tipo') as unknown),
    row.input,
  );
}
export async function runTool(
  db: Firestore,
  actor: Principal,
  name: string,
  args: Record<string, unknown>,
) {
  const tool = checkTool(name);
  if (!actor.grant || !canRun(actor, tool)) throw denied();
  const { requestId, substitui, ...input } = args;
  if (name === 'consultar_proposta' || name === 'listar_propostas') {
    tool.schema.parse(args);
    const rows = await review(
      db,
      actor,
      name === 'listar_propostas' ? { action: 'list' } : { action: 'get', id: id.parse(input.id) },
    );
    if ('items' in rows)
      return {
        items: rows.items.map(({ id, tool, status, updatedAt, revision, input, preview }) => ({
          id,
          tool,
          status,
          updatedAt,
          revision,
          produtoId: input.produtoId ?? null,
          nome: preview.nome ?? null,
          sku: preview.sku ?? null,
        })),
      };
    return {
      id: rows.id,
      status: rows.status,
      comment: rows.comment,
      revision: rows.revision,
      updatedAt: rows.updatedAt,
      tool: rows.tool,
      produtoId: rows.preview.produtoId ?? rows.input.produtoId ?? null,
      input: rows.input,
      blocked: rows.blocked,
      warnings: rows.warnings,
      confirmations: rows.confirmations,
      reviewPath: '/produtos/revisoes?id=' + rows.id,
    };
  }
  if (tool.kind === 'withdraw') {
    const {
      id: key,
      revision: rev,
      motivo,
    } = z.object({ id, revision, motivo: z.string() }).parse(tool.schema.parse(args));
    const row = await withdraw(db, actor, key, rev, motivo);
    return { id: row.id, status: row.status, revision: row.revision };
  }
  if ((requestId !== undefined || substitui !== undefined) && tool.kind !== 'proposal')
    throw denied();
  const key = requestId === undefined ? randomUUID() : id.parse(requestId);
  const replaces = substitui === undefined ? undefined : replacement.parse(substitui);
  if (replaces?.id === key)
    throw new McpError('Use um requestId novo para substituir uma proposta.');
  if (name === JUNTAR && replaces)
    throw new McpError('Cite todas as propostas em propostas, sem substitui.');
  const junta = name === JUNTAR ? await juntar(db, actor, input, key) : null;
  if (junta && 'conflitos' in junta)
    return {
      criada: false,
      conflitos: junta.conflitos,
      aviso:
        'Nada foi criado nem retirado. Decida cada campo e repita ' +
        JUNTAR +
        ' com o valor escolhido em ajustes, no mesmo formato de propor_edicao_produto, ou com o nome do campo em descartar para não o alterar. Fotos, vídeos e anexos usam posições: confira a galeria atual com obter_produto e envie em ajustes o arranjo final completo.',
    };
  const result = junta
    ? junta.row
    : await propose(db, actor, name, input, key, undefined, replaces);
  if (tool.kind === 'proposal' && 'id' in result) {
    const { send: _send, juncao, ...safe } = result;
    const faltando = await missing(db, result);
    return {
      ...(junta ? { criada: true } : {}),
      ...safe,
      ...(juncao ? { juntadas: juncao.propostas, decisoes: juncao.decisoes } : {}),
      reviewPath: '/produtos/revisoes?id=' + key,
      ...(replaces ? { substituida: { id: replaces.id, status: 'withdrawn' } } : {}),
      ...(faltando.length ? { faltando } : {}),
      ...(await pendentes(db, actor, result)),
    };
  }
  return result;
}
type Review = z.infer<typeof consoleReview>;
export function completeRows(desired: MlSizeChart, projected: MlSizeChart) {
  if (
    !projected.id ||
    (desired.id && desired.id !== projected.id) ||
    !desired.rows?.length ||
    desired.rows.length !== projected.rows?.length
  )
    return false;
  const ids = new Set<string>();
  return desired.rows.every((row) => {
    if (!row.varianteUid) return false;
    const mapped = findChartRow(projected, [row.varianteUid]);
    if (
      !mapped?.size ||
      !(mapped.size.value_id || mapped.size.value_name) ||
      !mapped.rowId.startsWith(projected.id + ':') ||
      (row.id && mapped.rowId !== row.id) ||
      ids.has(mapped.rowId)
    )
      return false;
    ids.add(mapped.rowId);
    return true;
  });
}
async function receipt(db: Firestore, tx: Transaction, row: Proposal) {
  const { tabMediId, integracaoId, operationId } = z
    .object({ tabMediId: docIdSchema, integracaoId: docIdSchema, operationId: id })
    .parse(row.send);
  const op = await tx.get(
    mlChartOperationCollection.docRef(db, { tabMediId, integracaoId }, operationId),
  );
  if (!op.exists) return 'unconfirmed';
  const value = mlChartOperationCollection.parse(op.data());
  if (
    value.kind !== 'sync' ||
    value.id !== operationId ||
    value.reviewedSellerId !== row.send?.reviewedSellerId ||
    value.chartIndex !== row.send?.chartIndex ||
    !isDeepStrictEqual(value.desired, row.send?.chart)
  )
    return 'conflict';
  if (value.status === 'validation' || value.validationErrors.length) return 'validation';
  if (value.status === 'conflict') return 'conflict';
  if (
    value.status !== 'completed' ||
    value.pending ||
    !completeRows(value.desired, value.projected)
  )
    return 'unconfirmed';
  return 'applied';
}
export async function review(
  db: Firestore,
  actor: Principal,
  command: Review,
): Promise<Proposal | { items: Proposal[] }> {
  if (command.action === 'list') {
    return db.runTransaction(async (tx) => {
      const bits = await authorize(db, tx, actor);
      const snap = await tx.get(
        mcpRecords.proposals
          .ref(db, {})
          .where('uid', '==', actor.uid)
          .orderBy('updatedAt', 'desc')
          .limit(50),
      );
      const items = snap.docs.flatMap((d) => {
        const row = schema.parse(JSON.parse(z.string().parse(d.get('json'))));
        // Stored by a newer version of these functions: after a rollback, one such
        // proposal must not hide all the others.
        if (!Object.hasOwn(tools, row.tool)) return [];
        const perm = needed(checkTool(row.tool), row.input);
        if ((bits & perm) !== perm) return [];
        const { send: _send, ...summary } = row;
        const { id, produtoId, nome } = row.input;
        return [
          {
            ...summary,
            input: {
              id: id ?? null,
              produtoId: produtoId ?? row.preview.produtoId ?? edicaoDe(row)?.produtoId ?? null,
            },
            preview: {
              nome: row.preview.nome ?? nome ?? record(row.preview.depois).nome ?? null,
              sku: proposedSku(row),
            },
          },
        ];
      });
      return { items };
    });
  }
  const { id: key } = command;
  const previous = await db.runTransaction(async (tx) =>
    unpack((await tx.get(ref(db, key))).data(), actor, await authorize(db, tx, actor)),
  );
  if (command.action === 'get') return previous;
  if (actor.grant) throw denied();
  const name = previous.tool;
  const tool = checkTool(name);
  if (tool.kind !== 'proposal') throw denied();
  if (command.action === 'edit') {
    pending(previous, command.revision, true);
    return schema.parse(await propose(db, actor, name, command.input, key, command.revision));
  }
  if (previous.revision !== command.revision) throw new McpError('Revisão desatualizada.');
  const approve = command.action === 'review' && command.decision === 'approve';
  // Any valid ERP session may approve, however old its login is.
  if (approve) assertApproval(previous, command.confirmations);
  const external = approve ? await remote(db, actor, name, previous.input) : undefined;
  const promoter = approve ? promoters[name] : undefined;
  const owned = promoter?.owner(previous.input, key) ?? null;
  const photoLease = owned ? randomUUID() : undefined;
  // Photos and media of one record share a lock, so promotions never interleave.
  const ownerLock = owned
    ? mcpRecords.credentials.docRef(db, {}, 'photos-' + digest(JSON.stringify(owned)))
    : null;
  if (photoLease && ownerLock) {
    // Avoid promoting an already obsolete upload. The actual attach below
    // repeats this check after Storage I/O, including the new arquivo anchors.
    await db.runTransaction(async (tx) => {
      const bits = await authorize(db, tx, actor, tool.permissions);
      const row = unpack((await tx.get(ref(db, key))).data(), actor, bits);
      pending(row, command.revision);
      const result = await tool.run(
        {
          db,
          tx,
          uid: actor.uid,
          bits,
          id: key,
          now: row.createdAt,
          applying: false,
          remote: external,
        },
        row.input,
      );
      if (!unchanged(row, result)) throw new McpError('Arquivos alterados. Revise a proposta.');
      // Serialize both the decision on this revision and all MCP promotions to the
      // same owner. The lease outlives the function timeout, including a lost response.
      if ((await tx.get(ownerLock)).get('leaseUntil') > Date.now())
        throw new McpError('Já existe um envio de arquivos para este cadastro.');
      const leaseUntil = Date.now() + 180_000;
      tx.set(ownerLock, { photoLease, leaseUntil, expiraEm: expiry(leaseUntil) });
      tx.update(ref(db, key), { photoLease, leaseUntil });
      tx.create(mcpRecords.audit.docRef(db, {}, photoLease), {
        action: 'promote',
        proposalId: key,
        revision: row.revision,
        uid: actor.uid,
        updatedAt: Date.now(),
      });
    });
    await promoter!.run(db, actor, previous.input, key);
  }
  return db.runTransaction(async (tx) => {
    const bits = await authorize(db, tx, actor, tool.permissions);
    const row = unpack((await tx.get(ref(db, key))).data(), actor, bits, photoLease);
    if (ownerLock && (await tx.get(ownerLock)).get('photoLease') !== photoLease) throw denied();
    if (row.revision !== command.revision || row.tool !== name)
      throw new McpError('Revisão desatualizada.');
    const next = {
      ...row,
      updatedAt: Date.now(),
      revision: row.revision + 1,
      comment: command.comment ?? '',
    };
    if (command.action === 'sent') {
      if (!row.send || !['sending', 'unconfirmed'].includes(row.status)) throw denied();
      requireBits(bits, PERM.integracao.write);
      if (name === prepareUptin) {
        const { status, situacao, destinos } = await uptinReceipt({ db, tx }, row, 'record');
        next.status = status;
        next.preview = { ...row.preview, situacao, destinos };
        // Keep the browser's explanation separate from the verified journal outcome.
        next.comment = status === 'applied' ? '' : (command.comment ?? row.comment ?? '');
      } else next.status = await receipt(db, tx, row);
    } else {
      pending(row, command.revision);
      if (command.decision === 'approve') {
        assertApproval(row, command.confirmations);
        await evidence(db, tx, actor, bits, row.input);
        const result = await tool.run(
          {
            db,
            tx,
            uid: actor.uid,
            bits,
            id: key,
            now: row.createdAt,
            applying: true,
            remote: external,
          },
          row.input,
        );
        if (!unchanged(row, result)) next.status = 'conflict';
        else {
          if (!result.apply && !result.send)
            throw new McpError('Proposta sem alterações aplicáveis.');
          if (result.send) requireBits(bits, PERM.integracao.write);
          tx.create(mcpRecords.audit.docRef(db, {}, key + '-approved-' + String(row.revision)), {
            action: 'approved',
            proposalId: key,
            revision: row.revision,
            uid: actor.uid,
            updatedAt: next.updatedAt,
            confirmations: row.confirmations,
          });
          result.apply?.();
          next.status = result.send ? 'sending' : 'applied';
        }
      } else next.status = command.decision === 'reject' ? 'rejected' : 'changes';
    }
    if (ownerLock) tx.delete(ownerLock);
    return persist(db, tx, actor, next);
  });
}
