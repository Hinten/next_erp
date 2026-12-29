/**
 * `GET /api/marketplace/mercado-livre/etiqueta?pedidoId=<id>&formato=pdf|zpl2`
 * — fetch a pedido's shipment label straight from Mercado Livre
 * (`GET /shipment_labels`) and stream the bytes back as a download. `pdf`
 * passes ML's bytes through untouched; `zpl2` strips any embedded DANFE ZPL
 * blocks from ML's ZIP (the ERP prints its own DANFE — legacy parity), falling
 * back to the original bytes whenever the strip does not apply (never block
 * printing).
 *
 * Requires `PERM.frete.read` — idempotent and free (no checkout), the
 * apps/melhor-envio `imprimir` precedent. The pedido ladder mirrors the STRICT
 * half of `nfeUpload.ts`, not its optimistic-enqueue `shouldUploadForPedido`:
 * a user is waiting for bytes here, so every gap is a hard 409 instead of a
 * queue-backoff retry.
 *
 * Responses: 200 binary (Content-Type byte-sniffed `%PDF`→pdf / `PK`→zip,
 * `Content-Disposition: attachment`, `Cache-Control: no-store`) · 400
 * `QUERY_INVALIDA` · 404 `PEDIDO_NAO_ENCONTRADO` · 409
 * `FRETE_NAO_MERCADO_LIVRE` / `FRETE_SEM_EXTERNAL_ID` / `ML_CONTA_INATIVA` /
 * `ML_INVOICE_PENDING` (NF-e not uploaded to ML yet) /
 * `ML_ETIQUETA_EM_PROCESSAMENTO` (ML still says `invoice_pending` but already
 * holds this pedido's NF-e: nothing to send, only to wait) /
 * `ML_ETIQUETA_AGENDADA` (ML holds the shipment for a later day — `pending`/
 * `buffered`; carries `liberacaoEm`, and the NF-e upload is already scheduled
 * for then, see `lib/marketplace/nfe/nfeUpload.ts`) /
 * `ML_ETIQUETA_INDISPONIVEL` (any other ML `failed_shipments` refusal) ·
 * conta/token/network errors map via `respond.ts`.
 */
import { NextResponse } from 'next/server';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { INTEGRACAO_FRETE, idFromRef } from '@delfrance/schemas';
import { pedidoCollection } from '@delfrance/data/admin/collections';
import {
  MercadoLivreLabelUnavailableError,
  createMercadoLivreApi,
  liberacaoDoEnvio,
  removeZplDanfeFromZip,
  type MercadoLivreApi,
  type MlShipment,
} from '@delfrance/integrations-mercado-livre';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { loadMercadoLivreContext } from '@/lib/marketplace/core/mercadoLivre';
import { isMercadoLivreError, mercadoLivreErrorResponse } from '@/lib/marketplace/core/respond';
import {
  chavesDeVendaDoPedido,
  lerNotaNoEnvio,
  mlJaTemANota,
} from '@/lib/marketplace/nfe/notaNoEnvio';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const querySchema = z.object({
  pedidoId: z.string().min(1),
  formato: z.enum(['pdf', 'zpl2']),
});

/** Legacy support message for a ML frete that never received its shipment id. */
const SEM_EXTERNAL_ID_MSG =
  'Não foi possível encontrar o frete no Mercado Livre deste pedido. ' +
  'Entre em contato com o suporte para que o problema possa ser verificado.';

/**
 * Content-Type + filename extension from the leading bytes; the requested
 * formato only breaks the tie when the bytes match neither signature.
 */
function sniffLabelBytes(
  bytes: Uint8Array,
  formato: 'pdf' | 'zpl2',
): { contentType: string; extension: 'pdf' | 'zip' } {
  // '%PDF'
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46
  ) {
    return { contentType: 'application/pdf', extension: 'pdf' };
  }
  // 'PK' — a ZIP (ML ships zpl2 zipped).
  if (bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    return { contentType: 'application/zip', extension: 'zip' };
  }
  return {
    contentType: 'application/octet-stream',
    extension: formato === 'pdf' ? 'pdf' : 'zip',
  };
}

/** The operator's clock: the ERP runs in one store, in São Paulo. */
const FORMATO_LIBERACAO = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** `18/12 às 13:05` in São Paulo time. */
function formatarLiberacao(ms: number): string {
  const partes = Object.fromEntries(
    FORMATO_LIBERACAO.formatToParts(new Date(ms)).map((p) => [p.type, p.value]),
  );
  return `${partes.day}/${partes.month} às ${partes.hour}:${partes.minute}`;
}

/**
 * 409 `ML_ETIQUETA_AGENDADA` when ML is holding the shipment for a later day
 * (`pending`/`buffered`) and says when it releases it; `null` for anything
 * else, so the caller keeps its generic refusal. One extra `GET /shipments`,
 * paid only after the label already failed. A failed read is not an error of
 * its own — the operator still gets the label refusal they would have got.
 */
async function etiquetaAgendada(
  api: MercadoLivreApi,
  shipmentId: string,
): Promise<NextResponse | null> {
  let shipment: MlShipment;
  try {
    shipment = await api.getShipment(shipmentId);
  } catch (err) {
    if (isMercadoLivreError(err)) return null;
    throw err;
  }
  const { retido, liberacaoMs } = liberacaoDoEnvio(shipment);
  if (!retido || liberacaoMs == null) return null;
  return NextResponse.json(
    {
      error:
        `O Mercado Livre libera esta etiqueta em ${formatarLiberacao(liberacaoMs)}. ` +
        'A NF-e será enviada automaticamente; imprima a etiqueta a partir desse horário.',
      code: 'ML_ETIQUETA_AGENDADA',
      liberacaoEm: new Date(liberacaoMs).toISOString(),
    },
    { status: 409 },
  );
}

/**
 * 409 `ML_ETIQUETA_EM_PROCESSAMENTO` when ML refuses the label with
 * `invoice_pending` although it already holds this pedido's NF-e; `null` for
 * anything else, a failed read included, so the caller keeps asking for the
 * note. The distinct code matters: `ML_INVOICE_PENDING` makes the browser
 * re-send the NF-e and wait 15 s.
 */
async function etiquetaEmProcessamento(
  db: Firestore,
  api: MercadoLivreApi,
  pedidoId: string,
  shipmentId: string,
): Promise<NextResponse | null> {
  const chaves = await chavesDeVendaDoPedido(db, pedidoId);
  if (chaves.length === 0) return null;
  try {
    if (!mlJaTemANota(await lerNotaNoEnvio(api, shipmentId, chaves))) return null;
  } catch (err) {
    if (isMercadoLivreError(err)) return null;
    throw err;
  }
  return NextResponse.json(
    {
      error:
        'O Mercado Livre já recebeu a NF-e deste envio, mas ainda não liberou a etiqueta. ' +
        'Não é preciso reenviar a nota: tente imprimir de novo mais tarde. Se demorar, fale com ' +
        `o suporte do Mercado Livre e informe o envio ${shipmentId}.`,
      code: 'ML_ETIQUETA_EM_PROCESSAMENTO',
    },
    { status: 409 },
  );
}

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.frete.read);
  if ('error' in auth) return auth.error;

  const query = querySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!query.success) {
    return NextResponse.json(
      {
        error: 'Query inválida: pedidoId e formato (pdf | zpl2) são obrigatórios.',
        code: 'QUERY_INVALIDA',
      },
      { status: 400 },
    );
  }
  const { pedidoId, formato } = query.data;

  const db = getAdminFirestore();
  const snap = await pedidoCollection.docRef(db, {}, pedidoId).get();
  if (!snap.exists) {
    return NextResponse.json(
      { error: 'Pedido não encontrado.', code: 'PEDIDO_NAO_ENCONTRADO' },
      { status: 404 },
    );
  }
  const pedido = pedidoCollection.parseRead(
    snap.data() ?? {},
    pedidoCollection.docPath({}, pedidoId),
  );

  const frete = pedido.freteInicial;
  // Covers frete == null too: only a Mercado Livre-owned frete has a label here.
  if (frete == null || frete.externalOptionIntegracao !== INTEGRACAO_FRETE.mercadoLivre) {
    return NextResponse.json(
      {
        error: 'O frete deste pedido não pertence ao Mercado Livre.',
        code: 'FRETE_NAO_MERCADO_LIVRE',
      },
      { status: 409 },
    );
  }
  const shipmentId = frete.externalId ?? '';
  if (shipmentId === '') {
    return NextResponse.json(
      { error: SEM_EXTERNAL_ID_MSG, code: 'FRETE_SEM_EXTERNAL_ID' },
      { status: 409 },
    );
  }
  // A ML frete without its integração ref cannot resolve a conta — same class
  // of inconsistency as the non-ML frete above (idFromRef('') guards a
  // malformed ref the same way as a missing one).
  const integracaoId =
    pedido.integracaoPedidoOuterRef == null ? '' : idFromRef(pedido.integracaoPedidoOuterRef);
  if (integracaoId === '') {
    return NextResponse.json(
      {
        error:
          'O pedido não tem integração de marketplace — não há como resolver a conta do Mercado Livre.',
        code: 'FRETE_NAO_MERCADO_LIVRE',
      },
      { status: 409 },
    );
  }

  // Hoisted so the label-refusal branch can ask ML about the shipment.
  let api: MercadoLivreApi | null = null;
  try {
    const ctx = await loadMercadoLivreContext(db, integracaoId);
    if (ctx.conta.ativo === false) {
      return NextResponse.json(
        { error: `Integração ${integracaoId} está inativa.`, code: 'ML_CONTA_INATIVA' },
        { status: 409 },
      );
    }
    const channelCtx = await ctx.resolveChannelContext();
    api = createMercadoLivreApi({
      getAccessToken: channelCtx.getAccessToken,
      onAccessTokenRejected: channelCtx.invalidateAccessToken,
    });

    // NO shipment-status precheck (legacy parity): fire the labels GET and map
    // ML's refusal in the catch — a precheck would double the ML round-trips.
    const result = await api.getShipmentLabels(shipmentId, formato);

    let bytes = result.bytes;
    if (formato === 'zpl2') {
      // null = nothing stripped / not a valid ZIP → fail-safe to the original
      // bytes, never block printing (legacy parity).
      const stripped = removeZplDanfeFromZip(bytes);
      if (stripped != null) bytes = stripped;
    }

    const sniff = sniffLabelBytes(bytes, formato);
    // `numero` is free-form wire data — a quote / '%' / non-latin1 char would
    // make the header invalid (undici throws) or break the client-side
    // decode, so anything outside a safe set falls back to the doc id.
    const rawName = String(pedido.numero ?? pedidoId);
    const safeName = /^[\w.-]+$/.test(rawName) ? rawName : pedidoId;
    // A Uint8Array is a valid undici body; the cast only bridges the DOM lib's
    // BodyInit typing (apps/nfe danfe route precedent).
    return new NextResponse(bytes as BodyInit, {
      status: 200,
      headers: {
        'Content-Type': sniff.contentType,
        'Content-Disposition': `attachment; filename="etiqueta-${safeName}.${sniff.extension}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    // BEFORE the generic mapper: the label refusal extends the package error
    // base, so mercadoLivreErrorResponse would bury it as a generic upstream
    // failure instead of the actionable 409.
    if (err instanceof MercadoLivreLabelUnavailableError) {
      if (err.mlMessage.includes('invoice_pending')) {
        const emProcessamento =
          api == null ? null : await etiquetaEmProcessamento(db, api, pedidoId, shipmentId);
        if (emProcessamento != null) return emProcessamento;
        return NextResponse.json(
          {
            error:
              'O Mercado Livre ainda aguarda a NF-e deste envio — envie a NF-e antes de imprimir a etiqueta.',
            code: 'ML_INVOICE_PENDING',
          },
          { status: 409 },
        );
      }
      // A shipment ML is HOLDING for a later day (the operator checked out
      // tomorrow's order early) has no label until ML releases it, and nothing
      // on our side can bring that forward — say WHEN instead of a bare refusal.
      // Only on this already-failed path, so a printable label pays nothing.
      const agendada = api == null ? null : await etiquetaAgendada(api, shipmentId);
      if (agendada != null) return agendada;
      // mlMessage is '' on the empty-body legacy guard — fall back to the
      // error's own PT message so the 409 never carries a blank reason.
      return NextResponse.json(
        {
          error: err.mlMessage === '' ? err.message : err.mlMessage,
          code: 'ML_ETIQUETA_INDISPONIVEL',
        },
        { status: 409 },
      );
    }
    if (isMercadoLivreError(err)) return mercadoLivreErrorResponse(err);
    throw err;
  }
}
