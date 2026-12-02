import { z } from 'zod';
import type { CollectionMetadata } from './types';
import { microsSinceEpoch, millisSinceEpoch } from './shared/datetime';
import { estadoEnviNFeMsgSchema, ESTADO_ENVI_NFE_MSG } from './enviNfeMsg';

// Mirror `PERM.fiscal` (byte 9, bits 72-74) from @delfrance/auth — same audit
// surface as `EnviNFeMsg` / `InutNumeracao`. The old Flutter `CartaDeCorrecao`
// was declared `permCode: 'cco'`, read by the fiscal role.
const PERM_FISCAL_READ = 1n << 72n;
const PERM_FISCAL_WRITE = 1n << 73n;
const PERM_FISCAL_DELETE = 1n << 74n;

// SEFAZ limits for the CC-e correction text (`xCorrecao`), from the e110110
// detEvento XSD (`minLength 15` / `maxLength 1000`).
const XCORRECAO_MIN = 15;
const XCORRECAO_MAX = 1000;

/**
 * `CartaDeCorrecao` — one Carta de Correção Eletrônica attempt (CC-e,
 * `RecepcaoEvento` `tpEvento=110110`). Subcollection of the NF-e
 * (`pedidos/{pedidoId}/nfev4/{nfeId}/cartacorrecao`) so a single NF-e can carry
 * **many** corrections, each with its own `nSeqEvento`. Every attempt is its own
 * doc (registrada or rejeitada), so the operator can always retrieve old
 * corrections (audit, reprint), mirroring the old Flutter `CartaDeCorrecao`
 * model (`.old/packages/pedido_nfe/lib/src/models.dart:406`).
 *
 * A record is a **sequence reservation** (#1676): created `aguardandoEnvio`
 * ('1') in a transaction BEFORE the send, under the deterministic id
 * `cce-NN-k`, then moved to its outcome — `concluido` ('3', cStat 135, or a
 * 573 that a consSit proved is this text), `aguardandoVinculo` ('v', 136,
 * awaiting its re-check) or `error` ('e'). The next `nSeqEvento` is the
 * highest sequence any record may hold at SEFAZ, plus one — never a count
 * (`proximaSequenciaCce`, `./cartaCorrecaoSequencia.ts`, shared by the
 * reservation in `apps/nfe` and the #1681 import's audit).
 *
 * Field-name note: we keep the SEFAZ wire name `xCorrecao` (not the old Flutter
 * `justificativa`). ⚠️ This collection DOES have a legacy corpus, under another
 * name: Flutter stored every CC-e at `…/nfev4/{nfeId}/cce`, with the operator's
 * text in `justificativa` and no stored `nSeqEvento` / `nProt`. The cutover
 * imports it into this collection with
 * `tools/migrations/src/2026-12-cce-cartacorrecao` (#1681) as `concluido` /
 * `error` records with their real `nSeqEvento`, under their legacy (auto) ids,
 * taking `xCorrecao` from the signed event — the text SEFAZ registered.
 */
export const cartaCorrecaoSchema = z.object({
  /** Correction text sent as `<xCorrecao>` — SEFAZ requires 15–1000 chars. */
  xCorrecao: z.string().min(XCORRECAO_MIN).max(XCORRECAO_MAX),
  /** Event sequence number (1–20), reserved before the send; may skip a held one. */
  nSeqEvento: z.number().int().min(1),

  /** Signed `<evento>` sent to SEFAZ. */
  xml_enviado: z.string().min(1).nullable(),
  /** Raw `retEnvEvento` reply from SEFAZ. */
  xml_retorno: z.string().min(1).nullable(),
  /** SEFAZ `retEvento.infEvento.cStat` — '135' = registrado e vinculado. */
  cStat: z.string().nullable(),
  /** Human-readable motivo. */
  xMotivo: z.string().nullable(),
  /** Event protocolo returned on cStat=135. */
  nProt: z.string().min(1).nullable(),
  /** Transport/error message when the round-trip failed before a SEFAZ reply. */
  error: z.string().nullable(),
  /** SEFAZ `tpEmis` for the event. */
  tpEmis: z.number().int().nullable(),

  /**
   * Async re-check gate (µs since epoch) — earliest a cStat-136 CC-e
   * (`estado='v'` aguardandoVinculo) may be re-sent. `null` on terminal records
   * (concluido / error). Mirrors `nfeSchema.proximaConsultaEm`. #81.
   */
  proximaConsultaEm: microsSinceEpoch().nullable().default(null),
  /** Re-send attempts for a pending CC-e; `null` on terminal records. #81. */
  retries: z.number().int().nullable().default(null),

  /**
   * Sends of an `aguardandoEnvio` reservation: 1 at creation, +1 on every
   * takeover of an orphaned one (#1676). Kept on the outcome for audit; `null`
   * on records written before reservations existed.
   */
  envios: z.number().int().min(1).nullable().default(null),
  /**
   * The highest CC-e `nSeqEvento` a consSit showed SEFAZ holding for this NF-e,
   * read when a send was refused 573 (#1676). The next reservation starts above
   * it, so a carta the ERP does not know about is never collided with twice.
   */
  nSeqEventoSefazMax: z.number().int().min(1).nullable().default(null),
  /**
   * The registered `<procEventoNFe>` read back from a consSit — the proof of a
   * carta whose own send reply was a 573 (#1676). Signed SEFAZ bytes, never
   * re-serialized; the CC-e PDF prefers it over `xml_retorno`.
   */
  xml_proc_evento: z.string().min(1).nullable().default(null),

  estado: estadoEnviNFeMsgSchema.default(ESTADO_ENVI_NFE_MSG.iniciado),
  timestamp: millisSinceEpoch().nullable().default(null),
  ultima_modificacao: millisSinceEpoch().nullable().default(null),
});

export type CartaCorrecao = z.infer<typeof cartaCorrecaoSchema>;

export const cartaCorrecaoMeta: CollectionMetadata = {
  collectionPath: 'pedidos/{pedidoId}/nfev4/{nfeId}/cartacorrecao',
  serverOwned: true,
  permissions: {
    read: PERM_FISCAL_READ,
    write: PERM_FISCAL_WRITE,
    delete: PERM_FISCAL_DELETE,
  },
};

export const cartaCorrecao = { schema: cartaCorrecaoSchema, meta: cartaCorrecaoMeta };
