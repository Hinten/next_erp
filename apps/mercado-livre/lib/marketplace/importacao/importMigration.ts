import type {
  DocumentSnapshot,
  Firestore,
  QueryDocumentSnapshot,
  Transaction,
} from 'firebase-admin/firestore';
import { sha256Hex } from '@delfrance/data/admin';
import { mlUptinPreview, type MlUptinPreview } from '@delfrance/schemas/mercado-livre';
import {
  migracaoUptinMercadoLivreCollection as operations,
  produtoCollection,
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  ESTADO_PUBLICACAO_ML,
  toOuterRef,
  type MigracaoUptinVariacao as Variation,
} from '@delfrance/schemas';
import {
  estadoFromMlStatus,
  idLocalMercadoLivre,
  isMigrationReportAbsent,
  itemSchema,
  ML_MULTIGET_MAX_IDS,
  MercadoLivreError,
  MercadoLivreHttpError,
  MercadoLivreReauthRequiredError,
  UPTIN_PENDING_TAG,
  UPTIN_SOURCE_TAG,
  type MercadoLivreApi,
  type MlItem,
} from '@delfrance/integrations-mercado-livre';
import { randomUUID } from 'node:crypto';
import {
  recordUptinRelease,
  verifyUptinApproval,
  UptinApprovalError,
  type UptinApproval,
} from './mcpUptin';

import { naoDocId, refMatchesIntegracao } from '../core/linkRefs';
import { consultarModeracoes } from '../anuncios/moderacoes';
import {
  agruparPorFamilia,
  destinoUptinConfirmado,
  familiaEmOutroAnuncio,
  fonteDuplicada,
  idDocFamiliaUptin,
  indexarVariacoesDeOrigem,
  mapearVariacoesExatas,
  membroIncompativel,
  mensagemUptin,
  montarReciboUptinConcluido,
  montarVinculoFamiliaUptin,
  montarVinculoMembroUptin,
  ownedLegacy,
  parseUptinReplacements,
  produtosConsistentes,
  UPTIN_ITEM_ID,
  variationId,
  vendedorConfere,
  type RecusaUptin,
} from './uptinVinculos';

export class UptinError extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

/** A shared-rule refusal (`uptinVinculos.ts`) as this handler's error. */
function recusar(recusa: RecusaUptin): UptinError {
  return new UptinError(mensagemUptin(recusa));
}

export interface UptinMigrationDeps {
  db: Firestore;
  api: Pick<
    MercadoLivreApi,
    | 'getItem'
    | 'getItemsByIds'
    | 'getLastModeration'
    | 'getMigrationLiveListing'
    | 'validateUptin'
    | 'startUptin'
  >;
  integracaoId: string;
  sellerUserId: number | null;
  approval?: UptinApproval;
}

export interface UptinSourceLink {
  produtoId: string;
  linkDocId: string;
}

export type UptinOutcome = 'iniciada' | 'pendente' | 'incerta' | 'liberada' | 'concluida';

const waiting = ESTADO_PUBLICACAO_ML.aguardandoMigracao;
export const UPTIN_CHECK_DELAY_SECONDS = 300;
const CONFIRMATION_GRACE_MS = UPTIN_CHECK_DELAY_SECONDS * 1000;
export const UPTIN_CHECK_TOPIC = 'uptin-check';

function operationRef(deps: Pick<UptinMigrationDeps, 'db' | 'integracaoId'>, itemId: string) {
  return operations.docRef(deps.db, {}, sha256Hex(`${deps.integracaoId}|${itemId}`));
}

export async function hasUptinOperation(db: Firestore, integracaoId: string, itemId: string) {
  return (await operationRef({ db, integracaoId }, itemId).get()).exists;
}

export async function isCurrentUptinCheck(
  db: Firestore,
  integracaoId: string,
  itemId: string,
  attempt: string | null,
): Promise<boolean> {
  if (attempt == null) return false;
  const op = await operationRef({ db, integracaoId }, itemId).get();
  if (!op.exists) return false;
  const claim = operations.parse(op.data());
  return claim.attempt === attempt && !claim.completed;
}

function sourceRef(db: Firestore, target: UptinSourceLink) {
  return produtoMercadoLivreLinkCollection.docRef(
    db,
    { produtoId: target.produtoId },
    target.linkDocId,
  );
}

function sourceVariations(db: Firestore, path: string) {
  return variacaoMercadoLivreLinkCollection
    .groupQuery(db)
    .where('produtoMercadoLivreOuterRef', 'in', [path, toOuterRef(path)]);
}

function exactMapping(
  item: MlItem,
  links: readonly DocumentSnapshot[],
  integracaoId: string,
  expectedIds?: readonly string[],
): Variation[] {
  const ids = expectedIds ?? (item.variations ?? []).map((row) => variationId(row.id));
  const byId = indexarVariacoesDeOrigem(
    links.map((snap) => ({
      docId: snap.id,
      produtoId: snap.ref.parent.parent?.id,
      data: snap.data(),
    })),
    integracaoId,
  );
  const result = mapearVariacoesExatas(ids, byId);
  if (!result.ok) throw recusar(result.recusa);
  return result.mapped;
}

async function verifyProducts(
  tx: Transaction,
  db: Firestore,
  parentId: string,
  rows: readonly Variation[],
) {
  const products = await tx.getAll(
    ...[parentId, ...rows.map((row) => row.produtoId)].map((id) =>
      produtoCollection.docRef(db, {}, id),
    ),
  );
  const parent = products[0];
  if (
    !produtosConsistentes(
      parent && { exists: parent.exists, paiId: parent.data()?.paiId },
      products.slice(1).map((snap) => snap.data()),
      parentId,
    )
  ) {
    throw recusar({ codigo: 'produtos-mudaram' });
  }
  return products.slice(1);
}

async function verifyUniqueSource(
  tx: Transaction,
  db: Firestore,
  integracaoId: string,
  itemId: string,
  path: string,
  bounded = false,
) {
  const query = produtoMercadoLivreLinkCollection.groupQuery(db).where('id', '==', itemId);
  const matches = await tx.get(bounded ? query.limit(11) : query);
  if (
    (bounded && matches.docs.length > 10) ||
    fonteDuplicada(
      matches.docs.map((doc) => ({ path: doc.ref.path, contaOuterRef: doc.data().contaOuterRef })),
      path,
      integracaoId,
    )
  ) {
    throw recusar({ codigo: 'origem-duplicada' });
  }
}

function verifySeller(
  deps: Pick<UptinMigrationDeps, 'sellerUserId'>,
  itemId: string,
  item: MlItem,
) {
  if (!vendedorConfere(item, itemId, deps.sellerUserId)) {
    throw recusar({ codigo: 'vendedor-diferente' });
  }
}

async function requireEligible(api: Pick<MercadoLivreApi, 'validateUptin'>, item: MlItem) {
  if (
    !UPTIN_ITEM_ID.test(item.id) ||
    item.family_name != null ||
    item.status === 'closed' ||
    !item.variations?.length
  )
    throw new UptinError('A migração exige um anúncio legado publicado com variações.');
  const eligibility = await api.validateUptin(item.id);
  if (!eligibility.is_valid) {
    const causes = eligibility.cause
      ?.slice(0, 10)
      .map((cause) => cause.message.slice(0, 300))
      .join(' ');
    throw new UptinError(
      `Anúncio inelegível para migração UPtin.${causes ? ` ${causes}` : ''}`,
      422,
    );
  }
}

type PreviewDeps = {
  db: Firestore;
  integracaoId: string;
  sellerUserId: number;
  api: Pick<MercadoLivreApi, 'getItem' | 'validateUptin'>;
};

/** Rebuilt from transactional reads on diagnosis, claim and immediately before dispatch.
 * Never choose a child by SKU, which need not be unique. */
async function reviewedMapping(
  tx: Transaction,
  db: Firestore,
  integracaoId: string,
  item: MlItem,
  target: UptinSourceLink,
  source: Record<string, unknown>,
) {
  if (
    source.status === 'closed' ||
    !item.status ||
    !item.seller_id ||
    !item.variations?.length ||
    item.variations.length > 100
  )
    throw new UptinError('Confira o estado e as variações da origem (máximo de 100).');
  const path = sourceRef(db, target).path;
  await verifyUniqueSource(tx, db, integracaoId, item.id, path, true);
  const links = await tx.get(sourceVariations(db, path).limit(101));
  const variations = exactMapping(item, links.docs, integracaoId);
  if (links.docs.length !== variations.length)
    throw new UptinError('Há vínculos adicionais de variação na origem. Revise o anúncio.');
  const products = await verifyProducts(tx, db, target.produtoId, variations);
  const variacoes = variations
    .map((row, index) => {
      const sku: unknown = products[index]?.data()?.sku;
      return { ...row, sku: typeof sku === 'string' ? sku : null };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  const binding = {
    integracaoId,
    produtoId: target.produtoId,
    linkDocId: target.linkDocId,
    itemId: item.id,
    sellerId: item.seller_id,
    status: item.status,
    variacoes,
  };
  const versao = sha256Hex(
    JSON.stringify({
      ...binding,
      estado: source.estado ?? null,
      titulo: source.title ?? null,
      categoria: source.category_id ?? null,
      statusERP: source.status ?? null,
      title: item.title ?? null,
      category: item.category_id ?? null,
      price: item.price ?? null,
      subStatus: [...(item.sub_status ?? [])].sort(),
      variants: item.variations
        .map((v) => ({
          id: variationId(v.id)!,
          sku: v.seller_custom_field ?? null,
          price: v.price ?? null,
          up: v.user_product_id ?? null,
          attributes: v.attribute_combinations?.map((a) => [a.id, a.value_id, a.value_name]) ?? [],
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    }),
  );
  return mlUptinPreview.parse({ ...binding, estado: 'elegivel', bloqueios: [], versao });
}

/** The MCP reader cannot submit or reconcile a migration. Only two ML GETs
 * are available and the Firestore transaction is explicitly read-only. */
export async function readUptinPreview(
  deps: PreviewDeps,
  itemId: string,
  target: UptinSourceLink,
  observed?: MlItem,
): Promise<MlUptinPreview> {
  const { db, api, integracaoId, sellerUserId } = deps;
  const ref = sourceRef(db, target);
  let status: string | null = null;
  function blocked(message: string, estado: MlUptinPreview['estado'] = 'bloqueado') {
    const result = {
      integracaoId,
      produtoId: target.produtoId,
      linkDocId: target.linkDocId,
      itemId,
      sellerId: sellerUserId,
      estado,
      status,
      variacoes: [],
      bloqueios: [message],
    };
    return mlUptinPreview.parse({ ...result, versao: sha256Hex(JSON.stringify(result)) });
  }
  try {
    const item = observed ?? (await api.getItem(itemId));
    verifySeller(deps, itemId, item);
    status = item.status ?? null;
    const preview = await db.runTransaction(
      async (tx) => {
        const [source, op] = await tx.getAll(ref, operationRef(deps, itemId));
        const raw = source?.data();
        const claim = op?.exists ? operations.parse(op.data()) : null;
        if (
          claim &&
          (claim.sellerUserId !== sellerUserId ||
            claim.produtoId !== target.produtoId ||
            claim.linkDocId !== target.linkDocId)
        )
          return blocked('A migração pertence a outro vínculo. Revise a origem no ERP.');
        if (claim?.completed)
          return blocked('A migração deste anúncio já foi concluída.', 'concluida');
        if (!raw || !ownedLegacy(raw, integracaoId, itemId))
          return blocked('O vínculo do anúncio mudou. Atualize a página.');
        if (item.tags?.some((tag) => tag === UPTIN_SOURCE_TAG || tag === UPTIN_PENDING_TAG))
          return blocked(
            'O Mercado Livre já iniciou a migração. Verifique o andamento no ERP.',
            'pendente',
          );
        if (claim || raw.estado === waiting)
          return blocked('Já existe uma migração pendente para este anúncio.', 'pendente');
        return reviewedMapping(tx, db, integracaoId, item, target, raw);
      },
      { readOnly: true },
    );
    if (preview.estado === 'elegivel') await requireEligible(api, item);
    return preview;
  } catch (err) {
    if (err instanceof UptinError) return blocked(err.message);
    if (err instanceof MercadoLivreHttpError && [400, 403, 404, 422].includes(err.status))
      return blocked('O Mercado Livre não confirmou a elegibilidade deste anúncio.');
    throw err;
  }
}

async function releaseClaim(
  deps: UptinMigrationDeps,
  target: UptinSourceLink,
  itemId: string,
  attempt: string,
  onlyBeforeDispatch = false,
) {
  const opRef = operationRef(deps, itemId);
  const ref = sourceRef(deps.db, target);
  return deps.db.runTransaction(async (tx) => {
    const [op, source] = await tx.getAll(opRef, ref);
    if (!op?.exists) return false;
    const claim = operations.parse(op.data());
    if (
      claim.completed ||
      claim.providerConfirmed ||
      claim.attempt !== attempt ||
      (onlyBeforeDispatch && claim.dispatching)
    )
      return false;
    await recordUptinRelease(deps.db, tx, attempt, deps.integracaoId, itemId);
    const raw = source?.data();
    if (ownedLegacy(raw, deps.integracaoId, itemId) && raw?.estado === waiting) {
      tx.update(ref, {
        estado: claim.previousState ?? ESTADO_PUBLICACAO_ML.publicado,
        ultimaModificacao: Date.now(),
      });
    }
    tx.delete(opRef);
    return true;
  });
}

async function confirmClaim(deps: UptinMigrationDeps, itemId: string, attempt: string) {
  const ref = operationRef(deps, itemId);
  await deps.db.runTransaction(async (tx) => {
    const op = await tx.get(ref);
    if (!op.exists) return;
    const claim = operations.parse(op.data());
    if (claim.attempt === attempt && !claim.completed && !claim.providerConfirmed) {
      tx.update(ref, { providerConfirmed: true });
    }
  });
}

export async function startUptinMigration(
  deps: UptinMigrationDeps,
  itemId: string,
  target: UptinSourceLink,
  armCheck: (attempt: string) => Promise<void>,
): Promise<UptinOutcome> {
  const { db, api, integracaoId, sellerUserId, approval } = deps;
  const ref = sourceRef(db, target);
  const opRef = operationRef(deps, itemId);
  const source = (await ref.get()).data();
  if (!ownedLegacy(source, integracaoId, itemId))
    throw new UptinError('O vínculo do anúncio mudou. Atualize a página.');
  if (source?.estado === waiting) {
    if (approval) throw new UptinApprovalError();
    return 'pendente';
  }
  const item = await api.getItem(itemId);
  verifySeller(deps, itemId, item);
  if (item.tags?.includes(UPTIN_SOURCE_TAG) || item.tags?.includes(UPTIN_PENDING_TAG)) {
    if (approval) throw new UptinApprovalError();
    return handleUptinMigration(deps, itemId, target, item);
  }
  await requireEligible(api, item);

  const attempt = approval?.id ?? randomUUID();
  const claimedAt = Date.now();
  const claimed = await db.runTransaction(async (tx) => {
    const [op, current] = await tx.getAll(opRef, ref);
    if (op?.exists) {
      if (operations.parse(op.data()).completed) {
        throw new UptinError(
          'A migração deste anúncio já foi concluída. Atualize os vínculos do produto.',
        );
      }
      return false;
    }
    const raw = current?.data();
    if (!ownedLegacy(raw, integracaoId, itemId))
      throw new UptinError('O vínculo do anúncio mudou. Atualize a página.');
    if (raw?.estado === waiting) return false;
    let variations: Variation[];
    if (approval) {
      const preview = await reviewedMapping(tx, db, integracaoId, item, target, raw!);
      await verifyUptinApproval(db, tx, approval, preview, 'claim');
      variations = preview.variacoes.map(({ id, produtoId, linkDocId }) => ({
        id,
        produtoId,
        linkDocId,
      }));
    } else {
      await verifyUniqueSource(tx, db, integracaoId, itemId, ref.path);
      const links = await tx.get(sourceVariations(db, ref.path));
      variations = exactMapping(item, links.docs, integracaoId);
      await verifyProducts(tx, db, target.produtoId, variations);
    }
    tx.create(
      opRef,
      operations.parse({
        // Named, never spread: the route hands in a WIDER object (it also
        // carries integracaoId + itemId) and the receipt's write parse refuses
        // unknown keys, which made every operator-started migration a 500.
        produtoId: target.produtoId,
        linkDocId: target.linkDocId,
        sellerUserId,
        attempt,
        claimedAt,
        dispatching: false,
        previousState: raw?.estado ?? null,
        variations,
      }),
    );
    tx.update(ref, { estado: waiting, ultimaModificacao: Date.now() });
    return true;
  });
  if (!claimed) {
    if (approval) throw new UptinApprovalError();
    return 'pendente';
  }

  // If the backstop cannot be armed, the POST has yet to leave this process.
  let armed = false;
  try {
    await armCheck(attempt);
    armed = true;
  } finally {
    if (!armed) await releaseClaim(deps, target, itemId, attempt, true);
  }
  // Start the grace period at dispatch, even if arming recovery took a while.
  let dispatch = false;
  try {
    const beforeDispatch = approval ? await api.getItem(itemId) : item;
    if (approval) {
      verifySeller(deps, itemId, beforeDispatch);
      if (
        beforeDispatch.family_name != null ||
        beforeDispatch.tags?.some((tag) => tag === UPTIN_SOURCE_TAG || tag === UPTIN_PENDING_TAG)
      )
        throw new UptinApprovalError();
    }
    dispatch = await db.runTransaction(async (tx) => {
      const [op, current] = await tx.getAll(opRef, ref);
      const raw = current?.data();
      if (!op?.exists || !ownedLegacy(raw, integracaoId, itemId) || raw?.estado !== waiting)
        return false;
      const claim = operations.parse(op.data());
      if (
        claim.completed ||
        claim.attempt !== attempt ||
        claim.dispatching ||
        claim.providerConfirmed
      )
        return false;
      if (approval) {
        if (
          claim.produtoId !== target.produtoId ||
          claim.linkDocId !== target.linkDocId ||
          claim.sellerUserId !== sellerUserId
        )
          throw new UptinApprovalError();
        const preview = await reviewedMapping(tx, db, integracaoId, beforeDispatch, target, {
          ...raw,
          estado: claim.previousState,
        });
        await verifyUptinApproval(db, tx, approval, preview, 'dispatch');
      }
      tx.update(opRef, { dispatching: true, dispatchedAt: Date.now() });
      return true;
    });
  } finally {
    if (!dispatch && approval) await releaseClaim(deps, target, itemId, attempt, true);
  }
  if (!dispatch) {
    if (approval) throw new UptinApprovalError();
    return 'pendente';
  }
  try {
    await api.startUptin(itemId);
  } catch (err) {
    if (
      err instanceof MercadoLivreReauthRequiredError ||
      (err instanceof MercadoLivreHttpError && [400, 401, 403, 422, 429].includes(err.status))
    ) {
      // An external start can win between validation and the POST. Keep the
      // claim on ambiguous conflicts and consult the provider before releasing.
      if (approval && !(err instanceof MercadoLivreReauthRequiredError)) {
        // A refusal may race a start made outside the ERP. Only the normal
        // notification path may reconcile it; this authorization is for start only.
        const fresh = await api.getItem(itemId);
        verifySeller(deps, itemId, fresh);
        if (
          !fresh.status ||
          fresh.status === 'closed' ||
          fresh.tags?.some((tag) => tag === UPTIN_SOURCE_TAG || tag === UPTIN_PENDING_TAG)
        )
          return 'pendente';
        try {
          await api.getMigrationLiveListing(itemId);
          return 'pendente';
        } catch (reportError) {
          if (!isMigrationReportAbsent(reportError)) throw reportError;
        }
      } else if (!(err instanceof MercadoLivreReauthRequiredError)) {
        const result = await handleUptinMigration(deps, itemId, target);
        if (result !== 'incerta' && result !== 'liberada') return result;
      }
      if (!(await releaseClaim(deps, target, itemId, attempt))) return 'pendente';
      throw err;
    }
    if (err instanceof MercadoLivreError) {
      console.warn('[mercado-livre] UPtin: confirmação da solicitação indisponível', {
        integracaoId,
        itemId,
        error: err.name,
        ...(err instanceof MercadoLivreHttpError ? { status: err.status } : {}),
      });
      return 'incerta';
    }
    throw err;
  }
  await confirmClaim(deps, itemId, attempt);
  return 'iniciada';
}

async function stampWaiting(deps: UptinMigrationDeps, target: UptinSourceLink, itemId: string) {
  const ref = sourceRef(deps.db, target);
  await deps.db.runTransaction(async (tx) => {
    const raw = (await tx.get(ref)).data();
    if (ownedLegacy(raw, deps.integracaoId, itemId) && raw?.estado !== waiting) {
      tx.update(ref, { estado: waiting, ultimaModificacao: Date.now() });
    }
  });
}

export async function handleUptinMigration(
  deps: UptinMigrationDeps,
  itemId: string,
  target: UptinSourceLink,
  observedItem?: MlItem,
): Promise<UptinOutcome> {
  const { db, api, integracaoId, sellerUserId } = deps;
  const ref = sourceRef(db, target);
  const opRef = operationRef(deps, itemId);
  const [sourceSnap, claimSnap] = await db.getAll(ref, opRef);
  const source = sourceSnap?.data();
  const claim = claimSnap?.exists ? operations.parse(claimSnap.data()) : null;
  if (claim?.completed) return 'concluida';
  if (source == null) {
    throw new UptinError('O vínculo de origem não está mais no ERP. Atualize a página.', 404);
  }
  if (!ownedLegacy(source, integracaoId, itemId))
    throw new UptinError('O vínculo do anúncio mudou. Atualize a página.');
  const item = observedItem ?? (await api.getItem(itemId));
  verifySeller(deps, itemId, item);
  const isSource = item.tags?.includes(UPTIN_SOURCE_TAG) === true;
  const hasMigrationTag = isSource || item.tags?.includes(UPTIN_PENDING_TAG) === true;
  if (claim && !claim.providerConfirmed && hasMigrationTag) {
    await confirmClaim(deps, itemId, claim.attempt);
  }
  if (isSource) await stampWaiting(deps, target, itemId);
  // Test the age before requesting evidence so an old read cannot expire a
  // newly dispatched attempt. Fall back to claimedAt for earlier claim rows.
  const graceElapsed =
    claim != null && Date.now() - (claim.dispatchedAt ?? claim.claimedAt) >= CONFIRMATION_GRACE_MS;
  let report;
  try {
    report = await api.getMigrationLiveListing(itemId);
  } catch (err) {
    // ML is migrating (its own tag says so) but has not published the report
    // yet: that is the normal middle of a migration, not a failure to retry.
    if (isMigrationReportAbsent(err) && hasMigrationTag) return 'pendente';
    if (isMigrationReportAbsent(err)) {
      if (claim) {
        if (claim.providerConfirmed) return 'pendente';
        if (!graceElapsed) return 'incerta';
        // Read the source again after the report's absence. An items webhook may
        // have fetched its snapshot before Mercado Livre tagged the item.
        const freshItem = await api.getItem(itemId);
        verifySeller(deps, itemId, freshItem);
        if (freshItem.tags?.some((tag) => tag === UPTIN_SOURCE_TAG || tag === UPTIN_PENDING_TAG)) {
          await confirmClaim(deps, itemId, claim.attempt);
          return 'pendente';
        }
        if (!freshItem.status || freshItem.status === 'closed') return 'pendente';
        const released = await releaseClaim(
          deps,
          target,
          itemId,
          claim.attempt,
          !claim.dispatching,
        );
        return released ? 'liberada' : 'pendente';
      }
      // Flutter-era waiting links carry no claim. An open, untagged source
      // with no provider migration can return to its observed status.
      const restored = await db.runTransaction(async (tx) => {
        const [current, op] = await tx.getAll(ref, opRef);
        const raw = current?.data();
        if (
          op?.exists ||
          !ownedLegacy(raw, integracaoId, itemId) ||
          raw?.estado !== waiting ||
          item.tags?.includes(UPTIN_PENDING_TAG) ||
          !item.status ||
          item.status === 'closed'
        )
          return false;
        tx.update(ref, {
          estado: estadoFromMlStatus(item.status, item.sub_status ?? null),
          status: item.status,
          sub_status: item.sub_status ?? null,
          ultimaModificacao: Date.now(),
        });
        return true;
      });
      return restored ? 'liberada' : 'incerta';
    }
    throw err;
  }
  if (report.item_id != null && report.item_id !== itemId) {
    throw new UptinError('O Mercado Livre retornou o status de outro anúncio.');
  }
  const hasReport =
    report.date_created != null ||
    report.migration_completed != null ||
    report.activation_completed != null ||
    report.new_items.length > 0;
  if (claim && !claim.providerConfirmed && !hasMigrationTag && hasReport) {
    await confirmClaim(deps, itemId, claim.attempt);
  }
  if (report.activation_completed == null || item.status !== 'closed' || !isSource) {
    if (item.status === 'closed' && isSource) {
      throw new UptinError(
        'O anúncio de origem foi encerrado, mas o Mercado Livre ainda não confirmou a ativação das variações.',
      );
    }
    return hasMigrationTag || hasReport ? 'pendente' : 'incerta';
  }

  const parsedReport = parseUptinReplacements(report, itemId);
  if (!parsedReport.ok) throw recusar(parsedReport.recusa);
  const { replacements } = parsedReport;
  const ids = parsedReport.newIds;
  const items = new Map<string, MlItem>();
  for (let offset = 0; offset < ids.length; offset += ML_MULTIGET_MAX_IDS) {
    const batch = ids.slice(offset, offset + ML_MULTIGET_MAX_IDS);
    const response = await api.getItemsByIds(batch, [
      'id',
      'seller_id',
      'family_id',
      'family_name',
      'user_product_id',
      'status',
      'sub_status',
      'category_id',
      'tags',
      'attributes',
      'attribute_combinations',
    ]);
    for (const entry of response) {
      const result = itemSchema.safeParse(entry.body);
      if (
        entry.code !== 200 ||
        !result.success ||
        !batch.includes(result.data.id) ||
        items.has(result.data.id)
      ) {
        throw new UptinError(
          'O Mercado Livre não confirmou todos os novos anúncios. Verifique novamente.',
        );
      }
      const member = result.data;
      const recusa = destinoUptinConfirmado(member, deps.sellerUserId);
      if (recusa) throw recusar(recusa);
      items.set(member.id, member);
    }
  }
  if (items.size !== ids.length)
    throw new UptinError('O Mercado Livre não retornou todos os novos anúncios.');

  const moderations = new Map(
    await Promise.all(
      [...items.values()].map(
        async (member) =>
          [
            member.id,
            await consultarModeracoes(api, member.id, member.status, member.sub_status),
          ] as const,
      ),
    ),
  );
  const now = Date.now();
  await db.runTransaction(async (tx) => {
    const [current, op] = await tx.getAll(ref, opRef);
    const raw = current?.data();
    if (raw == null) {
      if (op?.exists && operations.parse(op.data()).completed) return;
      throw new UptinError('O vínculo de origem foi removido durante a migração.');
    }
    if (!ownedLegacy(raw, integracaoId, itemId))
      throw new UptinError('O vínculo do anúncio mudou durante a migração.');
    const claim = op?.exists ? operations.parse(op.data()) : null;
    if (
      claim &&
      (claim.produtoId !== target.produtoId ||
        claim.linkDocId !== target.linkDocId ||
        claim.sellerUserId !== sellerUserId)
    ) {
      throw new UptinError('A solicitação de migração pertence a outro vínculo ou vendedor.');
    }
    await verifyUniqueSource(tx, db, integracaoId, itemId, ref.path);
    const sourceLinks = await tx.get(sourceVariations(db, ref.path));
    const sourceByPath = new Map(sourceLinks.docs.map((doc) => [doc.ref.path, doc.data()]));
    const expectedIds =
      claim?.variations.map((row) => row.id) ??
      (item.variations?.length ? undefined : [...replacements.keys()]);
    const mapped = exactMapping(item, sourceLinks.docs, integracaoId, expectedIds);
    const reportedSourceIds = (item.variations ?? []).map((row) => variationId(row.id));
    const mappedById = new Map(mapped.map((row) => [row.id, row]));
    const mappedPaths = new Set(mapped.map((row) => `${row.produtoId}/${row.linkDocId}`));
    if (
      mapped.length !== replacements.size ||
      mapped.some((row) => !replacements.has(row.id)) ||
      reportedSourceIds.some((id) => id == null || !mappedById.has(id)) ||
      claim?.variations.some((row) => {
        const current = mappedById.get(row.id);
        return current?.produtoId !== row.produtoId || current.linkDocId !== row.linkDocId;
      }) ||
      sourceLinks.docs.some(
        (snap) =>
          snap.data().itemId ||
          (snap.data().contaOuterRef != null &&
            !refMatchesIntegracao(snap.data().contaOuterRef, integracaoId)) ||
          (snap.data().id != null &&
            !mappedPaths.has(`${snap.ref.parent.parent?.id}/${snap.id}`) &&
            snap.data().status !== 'closed'),
      )
    ) {
      throw new UptinError(
        'A lista de variações do anúncio mudou ou a migração está incompleta. Revise os vínculos.',
      );
    }
    await verifyProducts(tx, db, target.produtoId, mapped);

    const families = agruparPorFamilia(mapped, replacements, items);
    const foundMembers = new Map<string, QueryDocumentSnapshot[]>();
    for (let offset = 0; offset < ids.length; offset += ML_MULTIGET_MAX_IDS) {
      const query = variacaoMercadoLivreLinkCollection
        .groupQuery(db)
        .where('itemId', 'in', ids.slice(offset, offset + ML_MULTIGET_MAX_IDS));
      for (const doc of (await tx.get(query)).docs) {
        const id: unknown = doc.data().itemId;
        if (typeof id !== 'string') continue;
        const matches = foundMembers.get(id) ?? [];
        matches.push(doc);
        foundMembers.set(id, matches);
      }
    }
    const destinations = [];
    for (const [familyId, members] of families) {
      const query = produtoMercadoLivreLinkCollection.groupQuery(db).where('id', '==', familyId);
      const matches = (await tx.get(query)).docs.filter((doc) =>
        refMatchesIntegracao(doc.data().contaOuterRef, integracaoId),
      );
      const existing = matches[0];
      if (
        familiaEmOutroAnuncio(
          matches.map((doc) => ({
            produtoId: doc.ref.parent.parent?.id,
            isUserProductModel: doc.data().isUserProductModel,
          })),
          target.produtoId,
        )
      ) {
        throw recusar({ codigo: 'familia-em-outro-anuncio', familyId });
      }
      const parent =
        existing?.ref ??
        produtoMercadoLivreLinkCollection.docRef(
          db,
          { produtoId: target.produtoId },
          idDocFamiliaUptin(familyId),
        );
      if (!existing && (await tx.get(parent)).exists)
        throw recusar({ codigo: 'conflito-familia', familyId });
      const allMembers = existing ? (await tx.get(sourceVariations(db, parent.path))).docs : [];
      const existingPaths = new Set(allMembers.map((doc) => doc.ref.path));
      const memberWrites = [];
      for (const { member, row } of members) {
        const matches = foundMembers.get(member.id) ?? [];
        const memberLink = matches[0];
        if (
          membroIncompativel({
            matches: matches.map((doc) => ({
              path: doc.ref.path,
              produtoId: doc.ref.parent.parent?.id,
              contaOuterRef: doc.data().contaOuterRef,
            })),
            existingPaths,
            allMembers: allMembers.map((doc) => ({
              path: doc.ref.path,
              produtoId: doc.ref.parent.parent?.id,
            })),
            produtoId: row.produtoId,
            integracaoId,
          })
        ) {
          throw recusar({ codigo: 'membro-incompativel', itemId: member.id });
        }
        const memberRef =
          memberLink?.ref ??
          variacaoMercadoLivreLinkCollection.docRef(
            db,
            { produtoId: row.produtoId },
            idLocalMercadoLivre(parent.id, member.id),
          );
        if (!memberLink && (await tx.get(memberRef)).exists)
          throw recusar({ codigo: 'conflito-membro', itemId: member.id });
        const old = sourceByPath.get(
          variacaoMercadoLivreLinkCollection.docPath({ produtoId: row.produtoId }, row.linkDocId),
        );
        memberWrites.push({
          ref: memberRef,
          data: montarVinculoMembroUptin({
            old,
            existente: memberLink?.data(),
            member,
            integracaoId,
            parentPath: parent.path,
            produtoId: row.produtoId,
            moderacoes: moderations.get(member.id),
          }),
        });
      }
      const updated = new Set(memberWrites.map((write) => write.ref.path));
      const family = montarVinculoFamiliaUptin({
        raw,
        existente: existing?.data(),
        integracaoId,
        familyId,
        familyName: members[0]!.member.family_name,
        facts: [
          ...allMembers.filter((doc) => !updated.has(doc.ref.path)).map((doc) => doc.data()),
          ...memberWrites.map((write) => write.data),
        ],
        dividida: families.size > 1,
        now,
      });
      if (!family.ok) throw recusar(family.recusa);
      destinations.push({ parent, memberWrites, data: family.data });
    }

    for (const destination of destinations) {
      tx.set(destination.parent, produtoMercadoLivreLinkCollection.parse(destination.data));
      for (const member of destination.memberWrites) {
        tx.set(member.ref, variacaoMercadoLivreLinkCollection.parse(member.data));
      }
    }
    for (const oldLink of sourceLinks.docs) tx.delete(oldLink.ref);
    tx.delete(ref);
    tx.set(
      opRef,
      operations.parse({
        ...montarReciboUptinConcluido({
          produtoId: target.produtoId,
          linkDocId: target.linkDocId,
          sellerUserId,
          claim,
          now,
        }),
        destinos: [...replacements].map(([id, itemId]) => ({ id, itemId })),
      }),
    );
  });
  return 'concluida';
}

export function isUptinTarget(
  target: UptinSourceLink & { integracaoId: string; itemId: unknown },
): target is UptinSourceLink & { integracaoId: string; itemId: string } {
  return (
    !naoDocId(target.integracaoId) &&
    !naoDocId(target.produtoId) &&
    !naoDocId(target.linkDocId) &&
    typeof target.itemId === 'string' &&
    UPTIN_ITEM_ID.test(target.itemId)
  );
}
